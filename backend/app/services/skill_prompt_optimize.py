"""Optimize Skill prompt drafts into structured execution instructions."""
from __future__ import annotations

import re
from typing import Any

from sqlalchemy.orm import Session

OPTIMIZE_SYSTEM_PROMPT = """
你是 Skill Prompt 优化助手。用户会提供 Skill 名称、功能说明，以及一段草稿或问题描述。
请将其改写成可直接粘贴到「Skill Prompt / 执行说明」中的中文执行规范。

输出要求：
1. 只输出优化后的 Skill Prompt 正文，不要 Markdown 代码围栏，不要前言或解释。
2. 使用清晰的 Markdown 二级标题组织，优先包含这些小节（可按内容取舍）：
   - ## 触发条件
   - ## 强制数据源 / 工具（若涉及取数）
   - ## 执行步骤
   - ## 计算与校验
   - ## 输出要求
   - ## 禁止事项
3. 保留用户原稿中的业务约束、接口名、字段口径、环境范围与禁令；不要编造不存在的表名、接口或字段。
4. 表述要可执行：写清「何时生效」「必须先做什么」「没有真实工具返回时如何处理」。
5. 若原稿已较完整，做结构化润色与去重，不要无意义加长。
6. 默认面向本平台对话 Agent：可调用 HTTP/数据源/沙箱等工具；强调先取数再结论，禁止臆造数值。
7. 若涉及金额/条数/汇总：必须写清「query_api_datasource 取数 → run_sandbox_code 二次计算 → 仅用沙箱 result 作答」；
   明确禁止把接口返回的样例行当全量口算。
8. 跨月成本：statisMonth 用逗号多月一次查询（或 YYYYMM~YYYYMM），不要只查起始月。
""".strip()


def _strip_fences(text: str) -> str:
    raw = (text or "").strip()
    if not raw.startswith("```"):
        return raw
    raw = re.sub(r"^```(?:markdown|md|text)?\s*\n?", "", raw, count=1, flags=re.IGNORECASE)
    raw = re.sub(r"\n?```\s*$", "", raw)
    return raw.strip()


def build_optimize_user_message(
    *,
    name: str = "",
    description: str = "",
    draft: str = "",
) -> str:
    parts = [
        "请根据以下信息优化 Skill Prompt：",
        f"名称：{(name or '').strip() or '（未填）'}",
        f"功能说明：{(description or '').strip() or '（未填）'}",
        "",
        "用户草稿 / 问题描述：",
        (draft or "").strip() or "（空）",
    ]
    return "\n".join(parts)


async def optimize_skill_prompt(
    db: Session,
    *,
    name: str = "",
    description: str = "",
    draft: str = "",
    user_id: int | None = None,
    is_admin: bool = False,
) -> dict[str, Any]:
    text = (draft or "").strip()
    if len(text) < 8:
        raise ValueError("请先在执行说明中简要描述问题或约束（至少约 8 字），再进行 AI 优化")

    from ..gateway.service import chat_completion

    result = await chat_completion(
        db,
        model="default",
        messages=[
            {"role": "system", "content": OPTIMIZE_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": build_optimize_user_message(
                    name=name,
                    description=description,
                    draft=draft,
                ),
            },
        ],
        temperature=0.3,
        timeout=90.0,
        user_id=user_id,
        is_admin=is_admin,
        source="skill_prompt_optimize",
    )
    prompt = _strip_fences(result.text or "")
    if len(prompt) < 20:
        raise RuntimeError("模型返回的执行说明过短，请重试或补充草稿内容")
    return {"prompt": prompt, "mode": "ai"}
