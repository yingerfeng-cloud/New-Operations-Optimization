"""Verify the official OpenAI connection using the application's actual tool protocol."""
import json
import os
from pathlib import Path
import sys
import tempfile


def main():
    if not os.environ.get("OPENAI_API_KEY"):
        print("OpenAI 实测缺少 OPENAI_API_KEY", file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix="optiforge-openai-") as directory:
        os.environ.update(RUNTIME_STORE_PATH=str(Path(directory) / "runtime.json"),
                          OPTIFORGE_DATA_DIR=directory, LLM_PROVIDER="openai", LLM_ENABLED="true",
                          LLM_TRANSPORT_MAX_ATTEMPTS="1")
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from app.services.llm_service import llm_service
        result = llm_service.test()
        print(json.dumps({"provider": "openai", "model": llm_service.config()["model"],
                          "protocol": result.get("protocol"), "function_calling": bool(result.get("function_calling")),
                          "provider_status": (result.get("diagnostics") or {}).get("http_status")}, ensure_ascii=False))
        return 0 if result.get("ok") and result.get("function_calling") else 1


if __name__ == "__main__":
    raise SystemExit(main())
