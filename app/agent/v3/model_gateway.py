from __future__ import annotations

import re
from typing import Any, Protocol

from app.agent.v3.models import ModelTurn, ToolCall
from app.services.llm_service import llm_service


class ModelGateway(Protocol):
    def complete(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> ModelTurn: ...


class ConfiguredModelGateway:
    """Translates the configured provider response into the V3 model contract."""

    @staticmethod
    def explicit_draft_request(message: str, has_active_draft: bool) -> bool:
        # Only bind an explicit draft action. Questions, result explanations and
        # ordinary conversation retain the model's normal automatic tool choice.
        create = re.search(r"(?:^|[。！？\n])\s*(?:请|帮我|为我|麻烦|给我|继续|你)*"
                           r"(?:新建|创建|发起|建立)[^，。！？\n]{0,80}(?:优化|调度|排程|规划)[^，。！？\n]{0,16}任务", message)
        if create and not re.search(r"(?:吗|么|是什么|如何|怎么|[?？])\s*$", message):
            return True
        update = re.match(r"\s*(?:请|帮我|为我|麻烦)*(?:更正|修正|补充|更新|把.{0,60}更新到|使用以下参数)", message)
        return bool(has_active_draft and update and "{" in message)

    def complete(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]], *,
                 required_tool_name: str | None = None) -> ModelTurn:
        if not llm_service.enabled():
            return ModelTurn(
                content=(
                    "当前尚未启用通用语言模型，因此我不能可靠地理解这条消息或自主选择 Skill。"
                    "请先在模型服务中配置并启用模型。"
                )
            )
        if required_tool_name:
            response = llm_service.chat_with_tools(messages, tools, required_tool_name=required_tool_name)
        else:
            response = llm_service.chat_with_tools(messages, tools)
        calls: list[ToolCall] = []
        for item in response.get("tool_calls") or []:
            function = item.get("function") or {}
            try:
                arguments = llm_service.parse_tool_arguments(function.get("arguments"))
                argument_error = None
            except Exception as exc:
                arguments = {}
                argument_error = str(getattr(exc, "detail", exc))
            calls.append(
                ToolCall(
                    call_id=str(item.get("id") or ""),
                    name=str(function.get("name") or ""),
                    arguments=arguments,
                    argument_error=argument_error,
                )
            )
        return ModelTurn(
            content=str(response.get("content") or ""),
            tool_calls=calls,
            provider_response_id=response.get("response_id"),
        )


configured_model_gateway = ConfiguredModelGateway()
