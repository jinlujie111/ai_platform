# 接口治理架构（解读与补充）

> 文档版本：v1.0  
> 更新日期：2026-09-23  
> 适用范围：`ai_platform` 上的接口治理与问答主链路  
> 落地位置：本架构做在 `ai_platform`。本地 `dsh`（DeepSeek Harness）只在某条路由显式需要跨智能体、改工作区或跑命令时调用，不承载接口注册、意图、参数和群机器人。

本文把「请求如何被理解、规划、执行、计算、分析」收成一套可配置的治理模型，并对照当前代码说明哪些已经有、哪些仍散落在提示词和 Python 常量里。

---

## 1. 这套架构解决什么

| 问题 | 做法 |
|------|------|
| 接口多，难维护 | Tool / API Registry 统一管理，带版本 |
| 接口一改，不知道影响谁 | 用依赖关系做影响分析 |
| 一句话不确定打哪个接口 | Intent Engine 识别意图，Planner 编排 DAG |
| 参数名经常变 | Schema Registry 集中定义入参、出参和字段映射 |
| 结果还要二次计算 | Compute Engine 按配置做同比、环比等指标 |
| 数字要变成结论 | Analysis Engine 用提示词模板写报告 |
| 结论要能追溯 | Evidence 记录每一步的入参、出参、耗时 |
| 配置经常改 | 注册中心可版本化；运行时读当前已发布版本 |

配置的编辑界面在平台「设置」里完成（接口、意图、映射、路由、试跑）。YAML 是同一份注册数据的导入/导出形式，不是唯一入口。存储继续用现有 MySQL，不另起 Nacos / Consul。

---

## 2. 完整流程

```text
用户请求
  → 请求入口（Gateway：认证、限流、日志）
  → 理解（Intent Engine → Policy Engine）
  → 规划（Planner + Tool/Schema/Prompt/Model Registry）
  → 执行（REST / MCP / Database → 归一化与校验 → Evidence）
  → 计算（SQL / Python，规则来自注册中心）
  → 分析（LLM + 提示词模板）
  → 返回回答和证据链
```

```mermaid
flowchart TD
  user[用户请求] --> gw[API Gateway]
  gw --> auth[Auth Service]
  auth --> intent[Intent Engine]
  intent --> policy[Policy Engine]
  policy --> planner[Planner]
  planner --> tools[Tool Registry / Schema Registry]
  planner --> regs[Prompt Registry / Model Registry]
  tools --> exec[执行: REST / MCP / Database]
  exec --> norm[Data Normalize / Schema Validate]
  norm --> evidence[Evidence]
  evidence --> compute[Compute Engine]
  compute --> analysis[Analysis Engine]
  analysis --> resp[回答 + Evidence]
```

### 2.1 请求入口

统一入口负责认证、限流和访问日志。业务接口不各自验 Token。

当前对应：登录与资源授权（`auth_api` / `access_control`）、Gateway 的路由、限流和用量（`backend/app/gateway`）。钉钉、飞书 webhook 是旁路入口，验签后进入同一条问答链路，不走浏览器登录。

### 2.2 理解层

Intent Engine 把自然语言变成结构化意图：意图名、实体、要用的接口、要做的计算、置信度。识别同时看意图词典和 Schema，避免只靠关键词。

Policy Engine 在规划之前拦截：用户权限、接口权限、频率、数据范围、注入类输入。不允许的请求不到达 Planner。

当前对应：`plan.py` 里的关键词分诊（成本、客户维度、闲聊）加上拿不准时再问 LLM；LangGraph 的 TopManager 按 `domain` 选域。权限在数据源和知识库的 `owner_id` / 授权上，还没有按「这次意图要用的接口」做一次集中策略判断。

### 2.3 规划层

Planner 根据意图和策略生成 DAG。步骤之间用 `$StepN.field` 传递结果。工具是否可调用、参数长什么样，以 Tool Registry 和 Schema Registry 为准。提示词模板和模型分别来自 Prompt Registry、Model Registry。

当前对应：DomainSupervisor 把问题拆成子任务，worker 再自己决定调 `query_api_datasource`、SQL、CLI、MCP 或沙箱。计划在模型输出里，没有可发布的 workflow 定义。模型路由已经在 Gateway 的 `ModelRoute`。

### 2.4 执行层

节点按 DAG 调用 REST、MCP 或数据库。返回先按 Schema 做归一化和校验，再写入 Evidence：接口名、入参、出参摘要、耗时、时间。

当前对应：HTTP 数据源（`api_datasource.py`）、SQL / CLI 数据源、MCP 客户端。字段说明有一部分写死在 `COST_PRODUCT_RESPONSE_FIELDS`。会话流转（`chat_trace`）能看到工具轨迹，还不是按步骤归档的证据链。

### 2.5 计算层

Compute Engine 只做确定性计算：清洗、指标、转换。同比、环比、多月汇总放在这里，不让分析模型心算。规则来自注册中心里的计算定义，执行可以用受控 SQL 或现有 Python 沙箱。

当前对应：`run_sandbox_code`。算不算、怎么算由当轮提示词决定，没有 `computations` 注册项。流水线 cron 是另一条离线同步路径，不进这条对话 DAG。

### 2.6 分析层

Analysis Engine 只消费已经校验过的数据和计算结果，套用提示词模板写出结论。响应同时带回 Evidence，方便核对数字从哪次调用来。

当前对应：Reduce 用 LLM 合并多次结果，QA 检查该调的工具是否真的调了。没有独立的分析模板版本。

---

## 3. 治理平台

治理平台是上面各层读取的注册数据，分两类：元数据注册、平台服务。

### 3.1 元数据注册

| 注册表 | 管什么 | 现在落在哪 |
|--------|--------|------------|
| API Registry | 名称、版本、端点、方法、认证、限流、依赖 | 数据源表：名称、类型、地址、账号、`extra` |
| Tool Registry | 工具定义、超时、重试、调用限制、依赖 | 代码里的工具清单（`chat_agent.py`）加 MCP 配置 |
| Schema Registry | 入参、出参、校验、字段映射、默认值 | 数据接入页的请求参数 / 响应字段；部分接口写死在 Python |
| Workflow Registry | DAG、条件、顺序、超时 | 尚无。现由分诊 + LangGraph 临时生成 |
| Prompt Registry | 模板、变量、版本、审核状态 | Skill 正文和 `plan.py` / `chat_agent.py` 里的提示词 |
| Model Registry | 模型、端点、配额、费用、能力 | Gateway：`ModelProvider` / `ModelDefinition` / `ModelRoute` / 用量账本 |
| Config 文档 | `apis` / `intents` / `routes` / `computations` | 尚无统一导出。意图词在 `plan.py` 常量里 |

七张表在库里可以分表存，对用户仍是设置里的四页：接口、意图、映射、路由。Prompt 和 Model 继续用现有 Skill 页和 Gateway 页，路由节点只引用它们的 id。

### 3.2 平台服务

| 服务 | 目标 | 现在 |
|------|------|------|
| Observability | 调用链、指标、告警、仪表盘 | Gateway 用量、会话流转。无告警 |
| Evaluation | 准确率、基准、A/B | QA 节点做工具是否调用的检查。无评测集 |
| Audit | 操作日志、权限变更、合规 | 流水线审批、聊天日志。接口变更本身没有审计单 |
| Metadata | 版本、变更记录、依赖图、血缘 | 数据源有更新时间。无依赖图 |

依赖图是影响分析的前提：Workflow 引用 API，计算引用 Schema 字段，分析模板引用计算输出。字段改名时顺着这张图列出受影响的 workflow、计算和提示词。

---

## 4. 核心数据流

示例问题：「分析深圳市 XX 公司最近半年的成本，包含同比环比」。

Intent Engine 输出：

```json
{
  "intent": "cost_analysis",
  "entities": {
    "supplier_name": "深圳市XX公司",
    "date_range": { "start": "2024-07-01", "end": "2025-01-01" }
  },
  "required_apis": ["supplier_query", "cost_query"],
  "calculations": ["yoy", "mom"],
  "confidence": 0.95
}
```

Policy Engine 检查用户权限、接口权限、频率、数据范围和输入安全。通过后给出 `{ "allowed": true, "policy_context": {} }`。任一检查失败则直接返回原因，不生成计划。

Planner 生成 DAG：

1. `supplier_query`，入参 `supplier_name`，产出 `supplier_id`。
2. `cost_query`，入参 `supplier_id = $Step1.supplier_id` 和日期范围，产出 `cost_records`。
3. `compute_yoy_mom`，输入 `$Step2.cost_records`，产出同比、环比。
4. `analyze`，输入第 2、3 步的结果，使用 `cost_analysis_template`。

执行层按这个顺序调用，每步记下 Evidence。响应形如：

```json
{
  "answer": "分析报告...",
  "evidence": [
    {
      "step": 1,
      "api": "supplier_query",
      "input": { "supplier_name": "深圳市XX公司" },
      "output": { "supplier_id": "S001" },
      "latency_ms": 45,
      "timestamp": "2025-01-15T10:00:00+08:00"
    }
  ]
}
```

低置信度时不直接执行：把候选意图交回用户确认，或退回现有的 LLM 分诊。

---

## 5. 接口变更影响分析

修改已注册接口时，用依赖图列出影响，而不是靠人记得谁在用。

示例：`cost_query` 出参新增 `tax_amount`。

| 范围 | 受影响对象 | 要做的事 |
|------|------------|----------|
| 直接 | Schema | 补上 `tax_amount` 的类型和说明 |
| 直接 | `compute_yoy_mom` | 确认税额要不要进入指标 |
| 间接 | `cost_analysis` workflow | 分析步骤的输入字段变了 |
| 间接 | Prompt Registry | 模板若要展示税额，升一个版本 |
| 验证 | 试跑 | 返回含新字段、指标仍正确、报告能引用该字段 |

变更写入审计：谁改的、旧 schema、新 schema、影响列表。通知留在平台内的变更记录即可，不必先做外部审批流。

---

## 6. 配置与运行时对照

| 配置 | 运行时组件 | 内容 |
|------|------------|------|
| `apis.yaml` | Tool / API Registry | 接口元数据、参数、认证 |
| `intents.yaml` | Intent Engine | 意图名、说法、所需接口与计算 |
| `routes.yaml` | Planner | 步骤、依赖、条件、引用的模板 |
| `computations.yaml` | Compute Engine | 指标定义和输入字段 |
| `prompts/*.yaml` | Prompt Registry | 分析模板和变量 |

这些文件与数据库互为导入导出。页面保存后，下一次问答读已发布版本。进行中的请求仍用它开始时的版本，避免半路换 schema。

一条「今年以来的成本」在页面上的配置顺序：

1. 接口页登记成本接口和 `statisMonth`、客户名字段。
2. 意图页把「成本 / 账单 / 消耗」收成 `cost_analysis`。
3. 映射页把月份、客户名填到对应参数；没有抽到的参数标成可空。
4. 路由页拉出：意图 → 接口 → 多月时进入同比/环比计算 → 分析模板。
5. 试跑只展示计划。确认后再真实调用，并把 Evidence 写进会话流转。

---

## 7. 与现有代码的落点

| 目标层 | 已有代码 | 接下来补的注册数据 |
|--------|----------|--------------------|
| 入口 / 模型 | `gateway`、`auth_api`、`access_control` | 接口级权限接到 Policy，而不是只在工具内部判断 |
| 理解 | `agent_runtime/plan.py` 的 `heuristic_triage` | `intents` 配置替代 `_COST_MARKERS` 等常量 |
| 规划 | `langgraph_app` 的 TopManager / DomainSupervisor | `routes` 作为可发布 DAG；图负责执行，不再兼任词典 |
| 执行 | `api_datasource.py`、`datasource.py`、`mcp_client.py` | 请求参数和响应字段全部进 Schema Registry |
| 计算 | `sandbox.py`、`run_sandbox_code` | `computations` 声明指标，沙箱只执行声明过的计算 |
| 分析 | Reduce / QA、Skill | 分析模板进 Prompt Registry，并带版本 |
| 证据 | `chat_trace`、`ChatTurnLog` | 按 DAG 步骤存 input / output / latency |
| 群入口 | `feishu_api.py`、`dingtalk_api.py` | 验签之后走同一条 Intent → Plan → Execute |

不在本阶段做的：用 Nacos/Consul 替换 MySQL、把整条链路迁到本地 `dsh`、A/B 实验平台、外部告警通道。跨智能体委派仍留给 `dsh` 的子代理 / Agent Teams；只有路由节点选了「交给本地 dsh」时，平台才把已经抽好的任务送出去，再把结果收回 Evidence。
