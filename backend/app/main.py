from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from typing import Any, Dict, Optional, List
from contextlib import asynccontextmanager
import asyncio
import json
import os
import shutil
import httpx
from sqlalchemy import text
from sqlalchemy.orm import Session

try:
    from .llm import call_llm, test_llm_connection
    from .database import engine, get_db, init_db
    from .knowledge_api import router as knowledge_router
    from .datasource_api import router as datasource_router
    from .pipeline_api import router as pipeline_router
    from .models import DataSource, KnowledgeBase, User
    from .services.knowledge import build_rag_context, retrieve
    from .services.chat_agent import KnowledgeToolRef, McpToolRef, build_agent_tag_context, run_tool_chat
    from .services.agent_runtime import run_agent_graph, resolve_triage
    from .services.agent_runtime.orchestrator import WorkerSpec
    from .services.agent_runtime.plan import apply_triage_to_workers
    from .services.data_tags import normalize_tags
    from .services.scheduler import start_scheduler, stop_scheduler
    from .access_control import RESOURCE_DS, RESOURCE_KB, can_use_resource
    from .deps_auth import require_usable_user
    from .middleware.request_id import RequestIdMiddleware
    from .gateway.errors import GatewayError
    from .gateway.schemas import UpstreamConfig
    from .gateway.service import chat_text as gateway_chat_text
except ImportError:
    from llm import call_llm, test_llm_connection
    from database import engine, get_db, init_db
    from knowledge_api import router as knowledge_router
    from datasource_api import router as datasource_router
    from pipeline_api import router as pipeline_router
    from models import DataSource, KnowledgeBase, User
    from services.knowledge import build_rag_context, retrieve
    from services.chat_agent import KnowledgeToolRef, McpToolRef, build_agent_tag_context, run_tool_chat
    from services.agent_runtime import run_agent_graph, resolve_triage
    from services.agent_runtime.orchestrator import WorkerSpec
    from services.agent_runtime.plan import apply_triage_to_workers
    from services.data_tags import normalize_tags
    from services.scheduler import start_scheduler, stop_scheduler
    from access_control import RESOURCE_DS, RESOURCE_KB, can_use_resource
    from deps_auth import require_usable_user
    from middleware.request_id import RequestIdMiddleware
    from gateway.errors import GatewayError
    from gateway.schemas import UpstreamConfig
    from gateway.service import chat_text as gateway_chat_text


@asynccontextmanager
async def lifespan(app: FastAPI):
    start_scheduler()
    yield
    await stop_scheduler()


app = FastAPI(title='AI Platform Demo', lifespan=lifespan)
app.add_middleware(RequestIdMiddleware)
init_db()
app.include_router(knowledge_router)
app.include_router(datasource_router)
app.include_router(pipeline_router)
try:
    from .auth_api import router as auth_router
except ImportError:
    from auth_api import router as auth_router
app.include_router(auth_router)
try:
    from .workspace_api import router as workspace_router
except ImportError:
    from workspace_api import router as workspace_router
app.include_router(workspace_router)
try:
    from .market_api import router as market_router
except ImportError:
    from market_api import router as market_router
app.include_router(market_router)
try:
    from .feishu_api import router as feishu_router
except ImportError:
    from feishu_api import router as feishu_router
app.include_router(feishu_router)
try:
    from .dingtalk_api import router as dingtalk_router
except ImportError:
    from dingtalk_api import router as dingtalk_router
app.include_router(dingtalk_router)
try:
    from .authz_api import router as authz_router
except ImportError:
    from authz_api import router as authz_router
app.include_router(authz_router)
try:
    from .gateway.router import router as gateway_router
except ImportError:
    from gateway.router import router as gateway_router
app.include_router(gateway_router)
try:
    from .sandbox_api import router as sandbox_router
except ImportError:
    from sandbox_api import router as sandbox_router
app.include_router(sandbox_router)
try:
    from .chat_log_api import router as chat_log_router
except ImportError:
    from chat_log_api import router as chat_log_router
app.include_router(chat_log_router)
try:
    from .skill_api import router as skill_router
except ImportError:
    from skill_api import router as skill_router
app.include_router(skill_router)

# Frontend static files (source + Vite dist under the same /static mount)
_web_root = os.path.join(os.path.dirname(__file__), '..', '..', 'web')
if not os.path.isdir(_web_root):
    _web_root = os.path.join(os.path.dirname(__file__), '..', '..', '..', 'web')
_web_dist = os.path.join(_web_root, 'dist')
app.mount('/static', StaticFiles(directory=_web_root), name='static')


def _can_use_kb(db: Session, user: User, resource) -> bool:
    return can_use_resource(db, user, resource, resource_type=RESOURCE_KB)


def _can_use_ds(db: Session, user: User, resource) -> bool:
    return can_use_resource(db, user, resource, resource_type=RESOURCE_DS)


def build_skill_context(skills: List[Any]) -> str:
    """Assemble enabled skill prompts into a system-context block."""
    blocks: list[str] = []
    for item in skills or []:
        if isinstance(item, dict):
            name = str(item.get('name') or '').strip()
            description = str(item.get('description') or '').strip()
            prompt = str(item.get('prompt') or '').strip()
        else:
            name = str(getattr(item, 'name', '') or '').strip()
            description = str(getattr(item, 'description', '') or '').strip()
            prompt = str(getattr(item, 'prompt', '') or '').strip()
        if not prompt and not description:
            continue
        title = name or '未命名 Skill'
        parts = [f'### {title}']
        if description:
            parts.append(f'说明：{description}')
        if prompt:
            parts.append(prompt)
        blocks.append('\n'.join(parts))
    if not blocks:
        return ''
    return (
        '## 已启用 Skill\n'
        '下列 Skill 为强制执行规范（软提示）。涉及取数/金额时：'
        '必须实际发起 tool_calls；接口返回的样例行≠全量，金额条数以沙箱 result 为准。\n'
        '与用户问题冲突时以用户当前请求为准，但不得因此跳过取数与沙箱。\n\n'
        + '\n\n'.join(blocks)
    )


@app.get('/')
async def index():
    candidates = [
        os.path.join(_web_dist, 'index.html'),
        os.path.join(_web_root, 'index.html'),
    ]
    for fp in candidates:
        if os.path.exists(fp):
            return FileResponse(fp, media_type='text/html')
    return JSONResponse({'error': 'index not found'}, status_code=404)


@app.get('/health')
async def health():
    return {'status': 'ok'}


@app.get('/ready')
async def ready():
    try:
        with engine.connect() as conn:
            conn.execute(text('SELECT 1'))
        return {'status': 'ready'}
    except Exception as exc:
        return JSONResponse(
            {'status': 'not_ready', 'error': str(exc) or 'database unavailable'},
            status_code=503,
        )


class ModelConfig(BaseModel):
    provider: str = Field(..., description='厂商标识，如 openai / anthropic / google / gateway')
    providerName: Optional[str] = None
    name: str = Field(..., description='模型名或 Gateway 逻辑模型/路由名')
    displayName: Optional[str] = None
    apiKey: str = ''
    baseUrl: str = ''
    # True: 使用管理员配置的平台逻辑模型/路由，无需用户自带 Key
    useGateway: bool = False


class ChatMessage(BaseModel):
    role: str
    content: str


class KnowledgeBaseChatRef(BaseModel):
    id: int
    embeddingApiKey: str = ''
    chromaApiKey: str = ''


class ChatMcpServer(BaseModel):
    name: str
    config: Dict[str, Any]


class ChatToolConfig(BaseModel):
    enabled: bool = True
    maxRounds: int = Field(default=6, ge=1, le=10)
    enabledTools: Optional[List[str]] = None
    allowMcp: bool = False
    allowPipeline: bool = False
    allowSandbox: bool = False


class SandboxLibraryConfig(BaseModel):
    package: str = ''
    alias: str = ''
    enabled: bool = True


class ChatSandboxConfig(BaseModel):
    enabled: bool = False
    timeoutSec: int = Field(default=30, ge=5, le=120)
    memoryMb: int = Field(default=256, ge=64, le=1024)
    allowNetwork: bool = False
    maxOutputChars: int = Field(default=20000, ge=2000, le=50000)
    pythonPath: str = ''
    libraries: Optional[List[SandboxLibraryConfig]] = None


class ChatSkill(BaseModel):
    id: Optional[str] = None
    name: str = ''
    description: str = ''
    prompt: str = ''


class ChatAgentSpec(BaseModel):
    """One enabled Agent used as a multi-agent worker."""

    id: str
    name: str
    description: str = ''
    tags: Optional[List[str]] = None
    # Business domain for hybrid hierarchy (TopManager). Falls back to tags domain:xxx.
    domain: Optional[str] = None
    knowledgeBaseIds: Optional[List[int]] = None
    dataSourceIds: Optional[List[int]] = None
    skills: Optional[List[ChatSkill]] = None
    toolConfig: Optional[ChatToolConfig] = None
    mcpServers: Optional[List[ChatMcpServer]] = None


class ChatReq(BaseModel):
    message: str
    model: Optional[ModelConfig] = None
    history: Optional[List[ChatMessage]] = None
    knowledgeBaseId: Optional[int] = None
    knowledgeBaseIds: Optional[List[int]] = None
    knowledgeBases: Optional[List[KnowledgeBaseChatRef]] = None
    dataSourceIds: Optional[List[int]] = None
    mcpServers: Optional[List[ChatMcpServer]] = None
    toolConfig: Optional[ChatToolConfig] = None
    sandboxConfig: Optional[ChatSandboxConfig] = None
    skills: Optional[List[ChatSkill]] = None
    agentId: Optional[str] = None
    agentName: Optional[str] = None
    agentTags: Optional[List[str]] = None
    # When true OR when agents has 1+ items: always run AgentGraph (mandatory).
    # Kept for backward compatibility; backend enables graph whenever workers exist.
    multiAgent: bool = False
    agents: Optional[List[ChatAgentSpec]] = None
    conversationId: Optional[str] = None
    embeddingApiKey: str = ''
    chromaApiKey: str = ''
    topK: Optional[int] = Field(default=None, ge=1, le=50)
    scoreThreshold: Optional[float] = Field(default=None, ge=0, le=1)


def _persist_orchestration_run(
    db: Session,
    *,
    request_id: str,
    conversation_id: str,
    user_id: int | None,
    message: str,
    result,
    total_ms: int,
    error: str = '',
) -> int | None:
    try:
        from .models import AgentOrchestrationNode, AgentOrchestrationRun
    except ImportError:
        from models import AgentOrchestrationNode, AgentOrchestrationRun
    try:
        plan = result.plan if result else {}
        run = AgentOrchestrationRun(
            request_id=request_id or '',
            conversation_id=conversation_id or '',
            user_id=user_id,
            status='error' if error else 'ok',
            mode=str((plan or {}).get('mode') or ''),
            input_message=message or '',
            final_answer=(result.answer if result else '') or '',
            plan_json=json.dumps(plan or {}, ensure_ascii=False, default=str),
            flow_json=json.dumps((result.flow if result else []) or [], ensure_ascii=False, default=str),
            qa_json=json.dumps((result.qa if result else {}) or {}, ensure_ascii=False, default=str),
            total_duration_ms=total_ms,
            error=error or '',
        )
        db.add(run)
        db.flush()
        if result:
            for stage in result.flow or []:
                node_type = 'worker'
                sid = str(stage.get('id') or '')
                if sid.startswith('ma_top_manager') or 'TopManager' in str(stage.get('name') or ''):
                    node_type = 'top_manager'
                elif sid.startswith('ma_domain_supervisor') or 'DomainSupervisor' in str(stage.get('name') or ''):
                    node_type = 'domain_supervisor'
                elif sid.startswith('ma_supervisor'):
                    node_type = 'supervisor'
                elif sid.startswith('ma_reduce'):
                    node_type = 'reduce'
                elif sid.startswith('ma_qa'):
                    node_type = 'qa'
                detail = stage.get('detail') if isinstance(stage.get('detail'), dict) else {}
                db.add(
                    AgentOrchestrationNode(
                        run_id=run.id,
                        node_key=sid,
                        node_type=node_type,
                        agent_id=str(detail.get('agentId') or ''),
                        agent_name=str(stage.get('name') or ''),
                        status=str(stage.get('status') or 'ok'),
                        goal=str(detail.get('goal') or ''),
                        output_text=str(detail.get('answerPreview') or detail.get('preview') or ''),
                        detail_json=json.dumps(detail, ensure_ascii=False, default=str),
                        duration_ms=int(stage.get('duration_ms') or 0),
                        error=str(stage.get('error') or ''),
                    )
                )
            for worker in result.worker_results or []:
                db.add(
                    AgentOrchestrationNode(
                        run_id=run.id,
                        node_key=f"worker_result_{worker.get('task_id')}",
                        node_type='worker_result',
                        agent_id=str(worker.get('agent_id') or ''),
                        agent_name=str(worker.get('agent_name') or ''),
                        status=str(worker.get('status') or 'ok'),
                        goal=str(worker.get('goal') or ''),
                        output_text=str(worker.get('answer') or '')[:20000],
                        detail_json=json.dumps(
                            {'task_id': worker.get('task_id'), 'error': worker.get('error')},
                            ensure_ascii=False,
                            default=str,
                        ),
                        duration_ms=int(worker.get('duration_ms') or 0),
                        error=str(worker.get('error') or ''),
                    )
                )
        db.commit()
        return run.id
    except Exception:
        db.rollback()
        return None


def _build_multi_agent_workers(
    req: ChatReq,
    *,
    default_tool_config: Optional[ChatToolConfig],
    default_mcp: list,
) -> list:
    """Build AgentGraph workers from request.

    Prefer `req.agents`. If empty but agentId/agentName is present (legacy single-agent
    clients), synthesize one worker so historical Agents still enter AgentGraph.
    """
    workers = []
    specs = list(req.agents or [])
    if not specs and (req.agentId or req.agentName):
        # Legacy / single-agent payload → one-node graph
        specs = [
            ChatAgentSpec(
                id=(req.agentId or req.agentName or 'agent').strip() or 'agent',
                name=(req.agentName or req.agentId or 'Agent').strip() or 'Agent',
                description='',
                tags=req.agentTags,
                knowledgeBaseIds=req.knowledgeBaseIds,
                dataSourceIds=req.dataSourceIds,
                skills=req.skills,
                toolConfig=req.toolConfig,
                mcpServers=req.mcpServers,
            )
        ]
    try:
        from .services.agent_runtime.domain import resolve_domain
    except ImportError:
        from services.agent_runtime.domain import resolve_domain
    for spec in specs:
        agent_id = (spec.id or '').strip()
        if not agent_id:
            continue
        # Multi-id join from UI (a,b) → keep as-is for display; workers already split by agents[]
        policy = spec.toolConfig or default_tool_config
        tool_dict = policy.model_dump() if policy else {}
        mcp_refs: list[McpToolRef] = []
        if spec.mcpServers is not None:
            for item in spec.mcpServers:
                name = (item.name or '').strip()
                if not name or not isinstance(item.config, dict):
                    continue
                mcp_refs.append(McpToolRef(name=name, config=item.config))
        elif tool_dict.get('allowMcp'):
            mcp_refs = list(default_mcp or [])
        tags = normalize_tags(spec.tags)
        workers.append(
            WorkerSpec(
                id=agent_id,
                name=(spec.name or agent_id).strip(),
                description=(spec.description or '').strip(),
                tags=tags,
                domain=resolve_domain(spec.domain, tags),
                knowledge_base_ids=[int(x) for x in (spec.knowledgeBaseIds or []) if x is not None],
                data_source_ids=[int(x) for x in (spec.dataSourceIds or []) if x is not None],
                skills_context=build_skill_context(spec.skills or []),
                tool_config=tool_dict,
                mcp_servers=mcp_refs,
            )
        )
    return workers


class TestModelReq(BaseModel):
    model: ModelConfig


class TestMcpReq(BaseModel):
    name: str
    config: Dict[str, Any]


def _wants_chat_stream(request: Request) -> bool:
    accept = (request.headers.get("accept") or "").lower()
    if "text/event-stream" in accept:
        return True
    flag = str(request.query_params.get("stream") or "").strip().lower()
    return flag in {"1", "true", "yes"}


def _sse_pack(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False, default=str)}\n\n"


@app.post('/api/chat')
async def chat(
    req: ChatReq,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    import time

    try:
        from .services.chat_trace import TraceCollector, persist_chat_turn_log
    except ImportError:
        from services.chat_trace import TraceCollector, persist_chat_turn_log

    text = (req.message or '').strip()
    if not text:
        return JSONResponse({'error': '消息不能为空'}, status_code=400)

    if not req.model:
        return JSONResponse(
            {
                'error': '未指定模型',
                'answer': '请先在「配置中心 → 模型配置」中选择平台模型，并点击「设为当前」。',
                'sources': [],
            },
            status_code=400,
        )

    cfg = req.model
    use_gateway = bool(getattr(cfg, "useGateway", False)) or (cfg.provider or "").lower() == "gateway"
    if not use_gateway and not cfg.apiKey:
        return JSONResponse(
            {
                'error': '缺少 API Key',
                'answer': f'当前模型「{cfg.displayName or cfg.name}」不可用。请在「配置中心 → 模型配置」中选择管理员配置的平台模型。',
                'sources': [],
            },
            status_code=400,
        )
    if not use_gateway and not cfg.baseUrl and cfg.provider not in ('anthropic', 'google'):
        return JSONResponse(
            {
                'error': '缺少 Base URL',
                'answer': f'当前模型「{cfg.displayName or cfg.name}」不可用。请在「配置中心 → 模型配置」中选择管理员配置的平台模型。',
                'sources': [],
            },
            status_code=400,
        )

    want_stream = _wants_chat_stream(request)
    progress_queue: asyncio.Queue | None = asyncio.Queue() if want_stream else None

    def _on_progress(payload: dict) -> None:
        if progress_queue is None:
            return
        try:
            progress_queue.put_nowait(("progress", payload))
        except Exception:
            pass

    trace = TraceCollector(on_event=_on_progress if want_stream else None)
    t_wall = time.perf_counter()
    request_id = getattr(request.state, 'request_id', '') or ''
    conversation_id = (req.conversationId or '').strip()
    label = cfg.displayName or cfg.name
    provider_label = cfg.providerName or cfg.provider

    async def _execute() -> tuple[int, dict, dict | None]:
        answer = ''
        sources: list = []
        tool_traces: list = []
        path = 'plain'

        history = None
        if req.history:
            history = [
                {'role': m.role, 'content': m.content}
                for m in req.history
                if m.role in ('user', 'assistant') and m.content
            ][-12:]

        system_context = ''
        kb_refs: list[KnowledgeBaseChatRef] = []
        if req.knowledgeBases:
            kb_refs = list(req.knowledgeBases)
        else:
            ids: list[int] = []
            if req.knowledgeBaseIds:
                ids.extend(int(item) for item in req.knowledgeBaseIds if item is not None)
            elif req.knowledgeBaseId is not None:
                ids.append(int(req.knowledgeBaseId))
            seen = set()
            for kb_id in ids:
                if kb_id in seen:
                    continue
                seen.add(kb_id)
                kb_refs.append(
                    KnowledgeBaseChatRef(
                        id=kb_id,
                        embeddingApiKey=req.embeddingApiKey,
                        chromaApiKey=req.chromaApiKey,
                    )
                )

        if kb_refs:
            merged: list[dict] = []
            missing = []
            trace.start('rag', '知识库检索', {'kbCount': len(kb_refs)})
            try:
                for ref in kb_refs:
                    knowledge_base = db.get(KnowledgeBase, ref.id)
                    if not _can_use_kb(db, user, knowledge_base):
                        missing.append(str(ref.id))
                        continue
                    hits = retrieve(
                        knowledge_base,
                        text,
                        embedding_api_key=ref.embeddingApiKey or req.embeddingApiKey,
                        chroma_api_key=ref.chromaApiKey or req.chromaApiKey,
                        top_k=req.topK,
                        score_threshold=req.scoreThreshold,
                    )
                    for hit in hits:
                        hit["knowledge_base_name"] = knowledge_base.name
                        merged.append(hit)
            except Exception as e:
                msg = str(e) or '知识库检索失败'
                trace.end('rag', name='知识库检索', status='error', error=msg, detail={'kbCount': len(kb_refs)})
                total_ms = int((time.perf_counter() - t_wall) * 1000)
                row = persist_chat_turn_log(
                    db,
                    trace=trace,
                    user_id=user.id,
                    username=user.username or '',
                    conversation_id=conversation_id,
                    request_id=request_id,
                    input_message=text,
                    output_answer=f'知识库检索失败：{msg}',
                    status='error',
                    error=msg,
                    model=label,
                    provider=provider_label or '',
                    agent_id=req.agentId or '',
                    agent_name=req.agentName or '',
                    path='rag',
                    total_duration_ms=total_ms,
                )
                return 502, {
                    'error': msg,
                    'answer': f'知识库检索失败：{msg}',
                    'sources': [],
                    'chatLogId': row.id if row else None,
                    'flow': trace.to_list(),
                    'totalDurationMs': total_ms,
                }, None
            if missing and not merged and len(missing) == len(kb_refs):
                trace.end(
                    'rag',
                    name='知识库检索',
                    status='error',
                    error='知识库不存在',
                    detail={'kbCount': len(kb_refs)},
                )
                total_ms = int((time.perf_counter() - t_wall) * 1000)
                row = persist_chat_turn_log(
                    db,
                    trace=trace,
                    user_id=user.id,
                    username=user.username or '',
                    conversation_id=conversation_id,
                    request_id=request_id,
                    input_message=text,
                    output_answer='选择的知识库不存在或已删除。',
                    status='error',
                    error='知识库不存在',
                    model=label,
                    provider=provider_label or '',
                    agent_id=req.agentId or '',
                    agent_name=req.agentName or '',
                    path='rag',
                    total_duration_ms=total_ms,
                )
                return 404, {
                    'error': '知识库不存在',
                    'answer': '选择的知识库不存在或已删除。',
                    'sources': [],
                    'chatLogId': row.id if row else None,
                    'flow': trace.to_list(),
                    'totalDurationMs': total_ms,
                }, None
            merged.sort(key=lambda item: float(item.get('score') or 0), reverse=True)
            per_kb = req.topK or 5
            limit = min(20, max(per_kb, per_kb * len(kb_refs)))
            sources = merged[:limit]
            system_context = build_rag_context(sources)
            trace.end(
                'rag',
                name='知识库检索',
                status='ok',
                detail={'kbCount': len(kb_refs), 'hitCount': len(sources)},
            )

        datasource_ids: list[int] = []
        if req.dataSourceIds:
            seen_ds = set()
            for item in req.dataSourceIds:
                if item is None:
                    continue
                ds_id = int(item)
                if ds_id in seen_ds:
                    continue
                seen_ds.add(ds_id)
                datasource_ids.append(ds_id)
        datasources = []
        if datasource_ids:
            for ds_id in datasource_ids:
                ds = db.get(DataSource, ds_id)
                if _can_use_ds(db, user, ds):
                    datasources.append(ds)
            if not datasources:
                total_ms = int((time.perf_counter() - t_wall) * 1000)
                row = persist_chat_turn_log(
                    db,
                    trace=trace,
                    user_id=user.id,
                    username=user.username or '',
                    conversation_id=conversation_id,
                    request_id=request_id,
                    input_message=text,
                    output_answer='选择的数据源不存在或已删除。',
                    status='error',
                    error='数据源不存在',
                    model=label,
                    provider=provider_label or '',
                    agent_id=req.agentId or '',
                    agent_name=req.agentName or '',
                    path='plain',
                    sources=sources,
                    total_duration_ms=total_ms,
                )
                return 404, {
                    'error': '数据源不存在',
                    'answer': '选择的数据源不存在或已删除。',
                    'sources': sources,
                    'chatLogId': row.id if row else None,
                    'flow': trace.to_list(),
                    'totalDurationMs': total_ms,
                }, None

        with trace.span('context', '组装上下文') as ctx_bag:
            skill_names = []
            for item in (req.skills or []):
                name = (getattr(item, 'name', None) or (item.get('name') if isinstance(item, dict) else '') or '').strip()
                if name:
                    skill_names.append(name)
            skill_context = build_skill_context(req.skills or [])
            if skill_context:
                system_context = (skill_context + ("\n\n" + system_context if system_context else "")).strip()
            agent_tags = normalize_tags(req.agentTags)
            tag_context = build_agent_tag_context(agent_tags)
            if tag_context:
                system_context = (tag_context + ("\n\n" + system_context if system_context else "")).strip()
            ctx_bag['detail'] = {
                'skillCount': len(req.skills or []),
                'skills': skill_names[:20],
                'skillInjected': bool(skill_context),
                'agentName': req.agentName or '',
                'dataSourceCount': len(req.dataSourceIds or []),
            }

        is_admin = (user.role or '').strip().lower() == 'admin'
        try:
            tool_cfg = req.toolConfig
            tools_enabled = True if tool_cfg is None else bool(tool_cfg.enabled)
            allow_pipeline = bool(tool_cfg.allowPipeline) if tool_cfg else False
            allow_mcp = bool(tool_cfg.allowMcp) if tool_cfg else False
            sandbox_cfg = req.sandboxConfig
            sandbox_enabled = bool(sandbox_cfg.enabled) if sandbox_cfg else False
            allow_sandbox = sandbox_enabled and bool(tool_cfg.allowSandbox) if tool_cfg else sandbox_enabled
            sandbox_payload = sandbox_cfg.model_dump() if sandbox_cfg else {}
            enabled_tools = tool_cfg.enabledTools if tool_cfg else None
            max_rounds = tool_cfg.maxRounds if tool_cfg else 6

            knowledge_tool_refs = [
                KnowledgeToolRef(
                    id=int(ref.id),
                    embedding_api_key=ref.embeddingApiKey or req.embeddingApiKey or '',
                    chroma_api_key=ref.chromaApiKey or req.chromaApiKey or '',
                )
                for ref in kb_refs
            ]
            mcp_refs: list[McpToolRef] = []
            if allow_mcp and req.mcpServers:
                for item in req.mcpServers:
                    name = (item.name or '').strip()
                    if not name or not isinstance(item.config, dict):
                        continue
                    mcp_refs.append(McpToolRef(name=name, config=item.config))

            want_sql = bool(datasources)
            want_kb_tool = bool(knowledge_tool_refs)
            want_pipeline = allow_pipeline
            want_mcp = allow_mcp and bool(mcp_refs)
            want_web = enabled_tools is None or any(
                str(name) == "fetch_web_page" for name in enabled_tools
            )
            want_sandbox = allow_sandbox
            use_tool_loop = tools_enabled and (
                want_sql or want_kb_tool or want_pipeline or want_mcp or want_web or want_sandbox
            )
            workers = _build_multi_agent_workers(
                req,
                default_tool_config=tool_cfg,
                default_mcp=mcp_refs,
            )
            triage_decision = None
            triage_meta = None
            if workers:
                with trace.span('triage', '分流判断') as triage_bag:
                    triage_decision = await resolve_triage(
                        db=db,
                        provider=cfg.provider,
                        model=cfg.name,
                        api_key=cfg.apiKey,
                        base_url=cfg.baseUrl,
                        message=text,
                        history=history,
                        workers=workers,
                        user_id=user.id,
                        request_id=request_id,
                        is_admin=is_admin,
                        use_gateway=use_gateway,
                    )
                    triage_meta = triage_decision.to_dict()
                    triage_bag['detail'] = {
                        **triage_meta,
                        'agentCount': len(workers),
                    }
                workers = apply_triage_to_workers(workers, triage_decision)

            # plain → 不进 AgentGraph；single/multi → 仅用分流后的 workers
            use_agent_graph = bool(workers) and (
                triage_decision is None or triage_decision.mode in {'single', 'multi'}
            )
            use_multi_agent = use_agent_graph  # keep response field name for UI
            has_rag = bool(sources)
            if use_agent_graph:
                path = 'agentgraph'
            elif triage_decision is not None and triage_decision.mode == 'plain':
                path = 'plain_triage'
            elif use_tool_loop and has_rag:
                path = 'rag_agent'
            elif use_tool_loop:
                path = 'agent'
            elif has_rag:
                path = 'rag'
            else:
                path = 'plain'

            multi_agent_meta = None
            if use_agent_graph:
                ma = await run_agent_graph(
                    db=db,
                    provider=cfg.provider,
                    model=cfg.name,
                    api_key=cfg.apiKey,
                    base_url=cfg.baseUrl,
                    message=text,
                    history=history,
                    system_context=system_context,
                    datasources=datasources,
                    knowledge_refs=knowledge_tool_refs,
                    workers=workers,
                    enabled_tools=enabled_tools,
                    sandbox_config=sandbox_payload,
                    user_id=user.id,
                    request_id=request_id,
                    is_admin=is_admin,
                    use_gateway=use_gateway,
                    on_progress=_on_progress if want_stream else None,
                    triage=triage_decision,
                )
                answer = ma.answer
                tool_traces = ma.tool_traces
                for stage in ma.flow or []:
                    # Keep chat turn flow aligned with orchestration stages
                    if isinstance(stage, dict):
                        trace.stages.append(dict(stage))
                multi_agent_meta = {
                    'architecture': 'agentgraph',
                    'triage': triage_meta,
                    'plan': ma.plan,
                    'workerResults': [
                        {
                            'taskId': w.get('task_id'),
                            'agentId': w.get('agent_id'),
                            'agentName': w.get('agent_name'),
                            'goal': w.get('goal'),
                            'status': w.get('status'),
                            'durationMs': w.get('duration_ms'),
                            'error': w.get('error') or '',
                            'answerPreview': (str(w.get('answer') or '')[:800]),
                        }
                        for w in (ma.worker_results or [])
                    ],
                    'qa': ma.qa,
                    'flow': ma.flow,
                }
                total_ms = int((time.perf_counter() - t_wall) * 1000)
                orch_id = _persist_orchestration_run(
                    db,
                    request_id=request_id,
                    conversation_id=conversation_id,
                    user_id=user.id,
                    message=text,
                    result=ma,
                    total_ms=total_ms,
                )
                if orch_id and multi_agent_meta is not None:
                    multi_agent_meta['orchestrationRunId'] = orch_id
            elif use_tool_loop:
                answer, tool_traces = await run_tool_chat(
                    provider=cfg.provider,
                    model=cfg.name,
                    api_key=cfg.apiKey,
                    base_url=cfg.baseUrl,
                    message=text,
                    history=history,
                    system_context=system_context,
                    datasources=datasources,
                    enabled_tools=enabled_tools,
                    max_rounds=max_rounds,
                    db=db,
                    knowledge_refs=knowledge_tool_refs,
                    mcp_servers=mcp_refs,
                    allow_pipeline=allow_pipeline,
                    allow_mcp=allow_mcp,
                    allow_sandbox=allow_sandbox,
                    sandbox_config=sandbox_payload,
                    agent_tags=agent_tags,
                    user_id=user.id,
                    request_id=request_id,
                    is_admin=is_admin,
                    use_gateway=use_gateway,
                    trace=trace,
                )
            else:
                with trace.span('llm', '模型推理', {'source': 'web_chat'}):
                    answer = await gateway_chat_text(
                        db,
                        provider=cfg.provider,
                        model=cfg.name,
                        api_key=cfg.apiKey,
                        base_url=cfg.baseUrl,
                        message=text,
                        history=history,
                        system_context=system_context,
                        user_id=user.id,
                        source='web_chat',
                        request_id=request_id,
                        is_admin=is_admin,
                        use_gateway=use_gateway,
                    )
            total_ms = int((time.perf_counter() - t_wall) * 1000)
            row = persist_chat_turn_log(
                db,
                trace=trace,
                user_id=user.id,
                username=user.username or '',
                conversation_id=conversation_id,
                request_id=request_id,
                input_message=text,
                output_answer=answer or '',
                status='ok',
                model=label,
                provider=provider_label or '',
                agent_id=req.agentId or '',
                agent_name=req.agentName or '',
                path=path,
                sources=sources,
                tool_traces=tool_traces,
                total_duration_ms=total_ms,
            )
            chat_log_id = row.id if row else None
            body = {
                'answer': answer,
                'sources': sources,
                'toolTraces': tool_traces,
                'model': label,
                'provider': provider_label,
                'chatLogId': chat_log_id,
                'conversationId': conversation_id,
                'requestId': request_id,
                'flow': trace.to_list() if not multi_agent_meta else (multi_agent_meta.get('flow') or trace.to_list()),
                'totalDurationMs': total_ms,
                'path': path,
            }
            if multi_agent_meta:
                body['multiAgent'] = multi_agent_meta
            if triage_meta:
                body['triage'] = triage_meta
            return 200, body, None
        except GatewayError as e:
            answer = f'调用大模型失败：{e.message}'
            total_ms = int((time.perf_counter() - t_wall) * 1000)
            row = persist_chat_turn_log(
                db,
                trace=trace,
                user_id=user.id,
                username=user.username or '',
                conversation_id=conversation_id,
                request_id=request_id,
                input_message=text,
                output_answer=answer,
                status='error',
                error=e.message,
                model=label,
                provider=provider_label or '',
                agent_id=req.agentId or '',
                agent_name=req.agentName or '',
                path=path,
                sources=sources,
                tool_traces=tool_traces,
                total_duration_ms=total_ms,
            )
            return e.status_code, {
                'error': e.message,
                'answer': answer,
                'sources': [],
                'toolTraces': [],
                'code': e.code,
                'chatLogId': row.id if row else None,
                'flow': trace.to_list(),
                'totalDurationMs': total_ms,
            }, (e.headers or None)
        except Exception as e:
            msg = str(e) or '调用大模型失败'
            answer = f'调用大模型失败：{msg}'
            total_ms = int((time.perf_counter() - t_wall) * 1000)
            row = persist_chat_turn_log(
                db,
                trace=trace,
                user_id=user.id,
                username=user.username or '',
                conversation_id=conversation_id,
                request_id=request_id,
                input_message=text,
                output_answer=answer,
                status='error',
                error=msg,
                model=label,
                provider=provider_label or '',
                agent_id=req.agentId or '',
                agent_name=req.agentName or '',
                path=path,
                sources=sources,
                tool_traces=tool_traces,
                total_duration_ms=total_ms,
            )
            return 502, {
                'error': msg,
                'answer': answer,
                'sources': [],
                'toolTraces': [],
                'chatLogId': row.id if row else None,
                'flow': trace.to_list(),
                'totalDurationMs': total_ms,
            }, None

    if not want_stream:
        status_code, body, headers = await _execute()
        if status_code >= 400:
            return JSONResponse(body, status_code=status_code, headers=headers or None)
        return body

    async def event_stream():
        task = asyncio.create_task(_execute())
        final_sent = False
        try:
            while True:
                if task.done() and (progress_queue is None or progress_queue.empty()):
                    break
                try:
                    kind, payload = await asyncio.wait_for(progress_queue.get(), timeout=0.4)
                except asyncio.TimeoutError:
                    continue
                if kind == "progress":
                    yield _sse_pack({"type": "progress", "stage": payload})
            status_code, body, _headers = await task
            event_type = "done" if status_code < 400 else "error"
            yield _sse_pack({"type": event_type, "statusCode": status_code, **body})
            final_sent = True
        except asyncio.CancelledError:
            if not task.done():
                task.cancel()
            raise
        except Exception as exc:
            if not task.done():
                task.cancel()
            if not final_sent:
                yield _sse_pack(
                    {
                        "type": "error",
                        "statusCode": 502,
                        "error": str(exc) or "stream failed",
                        "answer": f"调用大模型失败：{exc}",
                        "sources": [],
                        "toolTraces": [],
                        "flow": trace.to_list(),
                    }
                )
        finally:
            if not task.done():
                task.cancel()
                try:
                    await task
                except Exception:
                    pass

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post('/api/models/test')
async def test_model(
    req: TestModelReq,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    cfg = req.model
    use_gateway = bool(getattr(cfg, "useGateway", False)) or (cfg.provider or "").lower() == "gateway"
    if not use_gateway and not cfg.apiKey:
        return JSONResponse({'ok': False, 'message': '请先填写 API Key'}, status_code=400)
    if not cfg.name:
        return JSONResponse({'ok': False, 'message': '请填写模型名称'}, status_code=400)
    try:
        from .gateway.service import test_model_connection
    except ImportError:
        from gateway.service import test_model_connection
    try:
        result = await test_model_connection(
            db,
            model=cfg.name,
            upstream=None if use_gateway else UpstreamConfig(
                provider=cfg.provider,
                model=cfg.name,
                api_key=cfg.apiKey,
                base_url=cfg.baseUrl,
            ),
            user_id=user.id,
            is_admin=(user.role or '').strip().lower() == 'admin',
            request_id=getattr(request.state, 'request_id', '') or '',
        )
        return {'ok': True, 'message': '连接成功', 'reply': (result.text or '')[:200]}
    except GatewayError as e:
        return JSONResponse(
            {'ok': False, 'message': e.message, 'code': e.code},
            status_code=e.status_code,
            headers=e.headers or None,
        )
    except Exception as e:
        return JSONResponse({'ok': False, 'message': str(e) or '连接失败'}, status_code=502)


def _resolve_mcp_server(name: str, config: Dict[str, Any]) -> Dict[str, Any]:
    servers = config.get('mcpServers')
    if isinstance(servers, dict):
        server = servers.get(name)
        if server is None and len(servers) == 1:
            server = next(iter(servers.values()))
        if not isinstance(server, dict):
            raise ValueError('mcp.json 中未找到对应的 MCP 服务器配置')
        return server
    return config


@app.post('/api/mcp/test')
async def test_mcp(req: TestMcpReq, user: User = Depends(require_usable_user)):
    try:
        server = _resolve_mcp_server(req.name.strip(), req.config)
        url = str(server.get('url') or server.get('serverUrl') or '').strip()
        command = str(server.get('command') or '').strip()

        if url:
            if not url.startswith(('http://', 'https://')):
                return JSONResponse(
                    {'ok': False, 'message': 'MCP URL 必须以 http:// 或 https:// 开头'},
                    status_code=400,
                )
            headers = server.get('headers') if isinstance(server.get('headers'), dict) else {}
            headers = {str(key): str(value) for key, value in headers.items()}
            headers.setdefault('Accept', 'application/json, text/event-stream')
            payload = {
                'jsonrpc': '2.0',
                'id': 1,
                'method': 'initialize',
                'params': {
                    'protocolVersion': '2025-03-26',
                    'capabilities': {},
                    'clientInfo': {'name': 'ai-platform', 'version': '1.0'},
                },
            }
            timeout = httpx.Timeout(8.0, connect=5.0)
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                async with client.stream('POST', url, headers=headers, json=payload) as response:
                    status = response.status_code
                if status == 405:
                    async with client.stream('GET', url, headers=headers) as response:
                        status = response.status_code
            if status in (401, 403):
                return JSONResponse(
                    {'ok': False, 'message': f'MCP 服务已响应，但认证失败（HTTP {status}）'},
                    status_code=502,
                )
            if status >= 400:
                return JSONResponse(
                    {'ok': False, 'message': f'MCP 接口校验失败（HTTP {status}）'},
                    status_code=502,
                )
            return {'ok': True, 'message': f'MCP 服务连接成功（HTTP {status}）', 'transport': 'http'}

        if command:
            executable = shutil.which(command)
            if executable is None and os.path.isfile(command):
                executable = command
            if not executable:
                return JSONResponse(
                    {'ok': False, 'message': f'未找到 stdio 启动命令：{command}'},
                    status_code=400,
                )
            return {
                'ok': True,
                'message': f'stdio 命令可用：{executable}',
                'transport': 'stdio',
            }

        return JSONResponse(
            {'ok': False, 'message': 'mcp.json 必须包含 url 或 command 配置'},
            status_code=400,
        )
    except (ValueError, TypeError) as e:
        return JSONResponse({'ok': False, 'message': str(e)}, status_code=400)
    except httpx.TimeoutException:
        return JSONResponse({'ok': False, 'message': '连接超时，请检查 MCP 服务地址'}, status_code=504)
    except httpx.HTTPError as e:
        return JSONResponse({'ok': False, 'message': f'连接失败：{e}'}, status_code=502)
