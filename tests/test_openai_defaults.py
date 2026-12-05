import httpx

from app.services.llm_service import LLMService, OPENAI_BASE_URL, OpenAICompatibleAdapter
from app.storage.memory_store import STORE


def test_official_defaults_and_legacy_ark_credentials_are_isolated(monkeypatch):
    for name in ("LLM_PROVIDER", "LLM_BASE_URL", "LLM_MODEL", "LLM_ENABLED", "OPENAI_MODEL", "OPENAI_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ARK_API_KEY", "synthetic-ark")
    monkeypatch.setenv("LLM_MODEL", "previous-provider-endpoint")
    monkeypatch.setattr(STORE, "llm_config", {"provider": "volcengine_ark", "model": "previous", "enabled": True,
                                            "api_key": "synthetic-stored", "base_url": "https://ark.example/v3"})
    service = LLMService()
    cfg = service.config()
    assert (cfg["provider"], cfg["base_url"], cfg["model"]) == ("openai", OPENAI_BASE_URL, "gpt-6-luna")
    assert not cfg["enabled"] and not cfg["api_key_configured"]
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-official")
    assert service.enabled() and service._api_key() == "synthetic-official"
    assert service._api_key("openai_compatible", "https://example.test/v1") == ""
    assert service._api_key("openai", "https://example.test/v1") == ""
    assert service.config()["api_key_recovery_error"] is None
    assert "synthetic-official" not in str(service.config())
    assert STORE.llm_config["model"] == "previous"


def test_openai_only_binds_explicit_draft_actions():
    from app.agent.v3.model_gateway import ConfiguredModelGateway
    bind = ConfiguredModelGateway.explicit_draft_request
    assert bind("请帮我创建经济调度优化任务，先不要执行求解。", False)
    assert bind('更正参数如下：{"horizon": 24}', True)
    assert not bind('更正参数如下：{"horizon": 24}', False)
    assert not bind("什么是经济调度优化任务？", True)
    assert not bind("请不要创建经济调度优化任务", True)


def test_saved_openai_default_moves_to_luna(monkeypatch):
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    saved = {"provider": "openai", "model": "gpt-4.1-mini"}
    monkeypatch.setattr(STORE, "llm_config", saved)
    service = LLMService()
    assert service.config()["model"] == "gpt-6-luna"
    monkeypatch.setenv("OPENAI_MODEL", "default-override")
    assert service.config()["model"] == "default-override"
    saved["model"] = "custom-selection"
    assert service.config()["model"] == "custom-selection"


def test_luna_sends_compatible_effort_and_token_limit(monkeypatch):
    monkeypatch.setattr(STORE, "llm_config", {"provider": "openai", "model": "gpt-6-luna", "enabled": True})
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-official")
    requests = []

    def post(adapter, url, body, *, protocol):
        requests.append((url, body))
        message = {"content": '{"summary":"测试"}'}
        return httpx.Response(200, request=httpx.Request("POST", url), json={"choices": [{"message": message}]})

    monkeypatch.setattr(OpenAICompatibleAdapter, "_post", post)
    monkeypatch.setattr(OpenAICompatibleAdapter, "_record_protocol_success", lambda *args, **kwargs: None)
    service = LLMService()
    probe = {"type": "function", "function": {"name": "probe"}}
    service.chat_with_tools([{"role": "user", "content": "测试"}], [probe], required_tool_name="probe")
    assert service.explain_result({"cost": 4700}) == {"summary": "测试"}
    (tool_url, tool_body), (json_url, json_body) = requests
    assert tool_url == json_url == f"{OPENAI_BASE_URL}/chat/completions"
    assert tool_body["reasoning_effort"] == "none"
    assert tool_body["tool_choice"]["function"]["name"] == "probe"
    assert json_body["reasoning_effort"] == "low"
    for body in (tool_body, json_body):
        assert body["max_completion_tokens"] == service.config()["max_tokens"]
        assert "max_tokens" not in body and "temperature" not in body


def test_provider_change_requires_own_key_and_clears_previous_secret(client, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-official")
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("ARK_API_KEY", raising=False)
    monkeypatch.setattr(STORE, "llm_config", {})
    assert client.put("/api/llm/config",json={"provider":"openai","enabled":True}).is_success
    assert client.put("/api/llm/config",json={"base_url":"https://other.example/v1"}).status_code == 422
    third_party = {"provider":"openai_compatible","base_url":"https://other.example/v1","enabled":True,"model":"test"}
    assert client.put("/api/llm/config", json=third_party).status_code == 422
    assert client.put("/api/llm/config", json={**third_party,"api_key":"synthetic-custom"}).is_success
    assert LLMService()._api_key() == "synthetic-custom"
    assert client.put("/api/llm/config",json={"provider":"openai","enabled":True}).is_success
    assert LLMService()._api_key() == "synthetic-official"
    assert not STORE.llm_config["key_ciphertext"]
