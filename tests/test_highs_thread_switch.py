from __future__ import annotations

import pytest


def test_highs_thread_settings_can_change_in_the_same_service_process(client) -> None:
    # Explicit 1 -> 2 is independent of the host's choice of default thread count.
    # Revisit the default and both explicit settings without restarting the app.
    for threads in (None, 1, 2, None, 2, 1):
        request = {"model_code": "economic_dispatch", "async_run": False}
        if threads is not None:
            request["thread_num"] = threads

        response = client.post("/api/tasks", json=request)
        assert response.status_code == 200, response.text
        task = response.json()
        assert task["status"] == "SUCCESS", (threads, task["termination_condition"], task["error"])
        assert task["objective_value"] == pytest.approx(160300.0, abs=0.01)

        result = client.get(f"/api/tasks/{task['id']}/result")
        assert result.status_code == 200, result.text
        assert result.json()["solver_config"]["thread_num"] == threads
