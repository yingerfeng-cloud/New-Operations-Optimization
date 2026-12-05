// Exercise the production React application. HTTP reads cross-check the assets created by clicks.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium, expect } = require(require.resolve("@playwright/test", {paths: [path.join(__dirname, "../frontend")]}));

const baseURL = process.env.OPTIFORGE_ACCEPTANCE_URL || "http://127.0.0.1:18371";
const output = process.env.OPTIFORGE_EVIDENCE_DIR || "artifacts/qp-ui";
const miqp = process.argv[2] === "miqp";
const variables = miqp ? [["power", "出力", 3], ["online", "开机", 1]] : [["power", "出力", 4], ["reserve", "备用", 4]];
const constraint = miqp ? "power <= 1 + online" : "power + reserve <= 4";
const objective = miqp ? "(power - 1.3)**2 + 0.05 * online" : "(power + reserve - 4)**2 + (reserve - 1)**2";

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({baseURL, viewport: {width: 1550, height: 990}});
  page.setDefaultTimeout(15000);
  page.on("response", async response => {
    if (response.status() >= 400 && response.url().includes("/api/")) {
      console.error(response.status(), new URL(response.url()).pathname, (await response.text()).slice(0, 1800));
    }
  });
  await fs.mkdir(output, {recursive: true});
  const screenshot = name => page.screenshot({path: path.join(output, name + ".png")});
  const button = name => page.getByRole("button", {name, exact: typeof name === "string"});
  async function clickAndRead(control, matches, checkRequest) {
    const pending = page.waitForResponse(r => r.request().method() === "POST" && matches(new URL(r.url()).pathname));
    await control.click();
    const response = await pending;
    assert.ok(response.ok(), (await response.text()).slice(0, 2000));
    if (checkRequest) checkRequest(response.request().postDataJSON());
    return response.json();
  }
  async function read(route) {
    const response = await page.request.get(route);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  async function completed(id) {
    await expect.poll(async () => {
      const task = await read("/api/tasks/" + id);
      if (["FAILED", "INFEASIBLE", "TIMEOUT"].includes(task.status)) throw Error(JSON.stringify([task.status, task.error]));
      return task.status;
    }, {timeout: 60000}).toBe("SUCCESS");
    return read("/api/tasks/" + id + "/result");
  }
  try {
    await page.goto("/models/create");
    await page.getByTestId("scenario-select").click();
    await page.locator(".ant-select-item-option:visible").first().click();
    await expect(page.getByTestId("scenario-select")).not.toContainText("未选择");
    await page.locator('[data-field-code="name"] input').fill("二次调度 " + (miqp ? "MIQP " : "QP ") + Date.now());
    await page.getByText("高级编辑：模型编码").click();
    await page.locator('[data-field-code="model_code"] input').fill("quad_" + Date.now());
    await button(/模型语义/).first().click();
    for (const [code, name, upper] of variables) {
      await button(/新增变量|添加变量/).first().click();
      const form = page.getByRole("dialog", {name: "新增变量"});
      await form.getByLabel("编码", {exact: true}).fill(code);
      await form.getByLabel("名称", {exact: true}).fill(name);
      if (code === "online") {
        await form.locator(".ant-select").click();
        await page.locator(".ant-select-item-option:visible").filter({hasText: "0-1 变量"}).click();
      }
      await form.getByLabel("上界").fill(String(upper));
      await form.getByRole("button", {name: /保\s*存/}).click();
      await expect(form).toBeHidden();
    }
    await button(/数学展开/).first().click();
    for (const [kind, name, formula] of [["约束公式", "出力上限", constraint], ["目标函数", "原二次成本", objective]]) {
      await button("新增" + kind).click();
      const modal = page.locator(".ant-modal:visible").last();
      await modal.getByLabel("公式名称").fill(name);
      if (kind === "目标函数") await modal.getByText("最小化", {exact: true}).click();
      await modal.locator(".cm-content").fill(formula);
      await modal.getByRole("button", {name: "后端编译与展开"}).click();
      await expect(modal.getByText("后端权威编译通过，可参与求解")).toBeVisible();
      await modal.getByRole("button", {name: "应用公式"}).click();
    }
    await button("编译模型（后端权威）").click();
    await expect(page.locator(".ant-modal-confirm-title").filter({hasText: "通用模型结构权威编译成功"})).toBeVisible();
    await button("知道了").click();
    await button("保存草稿").click();
    await expect(page).toHaveURL(/\/models\/[^/]+\/edit/);
    const modelId = new URL(page.url()).pathname.split("/")[2];
    await expect.poll(async () => (await read("/api/models/" + modelId)).generic_spec?.objective?.terms?.length).toBeGreaterThan(0);
    const draft = await read("/api/models/" + modelId);
    await screenshot("01-model");
    await button(/校验发布/).first().click();
    if (miqp) await button("使用 SCIP").click();

    const trial = await runTrial(undefined, "02-trial");
    const testedHash = (await read("/api/models/" + modelId)).tested_content_hash;
    const trialZero = miqp ? await runTrial(0, "02-trial-zero") : undefined;
    if (miqp) assert.equal((await read("/api/models/" + modelId)).tested_content_hash, testedHash);
    const published = await clickAndRead(button("发布模型"), p => p.endsWith("/publish"));
    assert.equal(published.id, modelId);
    assert.equal(published.status, "published");
    await expect(page).toHaveURL(new RegExp("/models/" + draft.id + "$"));
    await screenshot("03-published");

    const formal = await runFormal(undefined, "04-result");
    const formalZero = miqp ? await runFormal(0, "04-result-zero") : undefined;
    let serviceDefault, serviceZero;
    if (miqp) {
      await page.goto("/model-services");
      await page.getByRole("button").filter({hasText: modelId}).click();
      await page.getByRole("tab", {name: "在线调试"}).click();
      const debug = page.getByRole("tabpanel", {name: "在线调试"});
      serviceDefault = await runDebug(debug, undefined, "05-service-default");
      await debug.getByRole("button", {name: "新建测试调用"}).click();
      serviceZero = await runDebug(debug, 0, "06-service-zero");
      for (const run of [trial, trialZero]) assert.equal(run.tested_content_hash, published.content_hash);
      for (const run of [formal, formalZero, serviceDefault, serviceZero]) assert.equal(run.model_content_hash, published.content_hash);
      assert.equal(new Set([trial, trialZero, formal, formalZero, serviceDefault, serviceZero].map(run => run.id)).size, 6);
    }

    async function setMipGap(surface, targetGap) {
      const field = surface.getByRole("spinbutton", {name: "目标相对间隙（mip_gap）"});
      if (!miqp) {
        await expect(field).toHaveCount(0);
        return;
      }
      await expect(field).toBeEditable();
      if (targetGap === undefined) {
        await expect(field).toHaveAttribute("placeholder", "0.001");
        await expect(field).toHaveValue("");
        await field.fill("0.0005");
        await expect(field).toHaveAttribute("aria-valuenow", "0.0005");
        await field.clear();
        await expect(field).toHaveValue("");
      } else {
        await field.fill(String(targetGap));
        await field.blur();
        await expect(field).toHaveAttribute("aria-valuenow", String(targetGap));
      }
    }

    async function solveFromPage(control, endpoint, targetGap, gapInSolverConfig) {
      const task = await clickAndRead(control, route => route === endpoint, payload => {
        if (endpoint === "/api/tasks") assert.equal(payload.model_id, modelId);
        const options = gapInSolverConfig ? payload.solver_config ?? {} : payload;
        assert.equal(Object.hasOwn(options, "mip_gap"), targetGap !== undefined);
        assert.equal(options.mip_gap, targetGap);
      });
      const result = await completed(task.id);
      const finished = await read("/api/tasks/" + task.id);
      assert.equal(finished.model_id, modelId);
      const record = { ...observation(result), model: modelId, model_content_hash: finished.model_content_hash,
        tested_content_hash: finished.trace?.model_test?.tested_content_hash, endpoint, submitted_mip_gap: targetGap ?? null };
      if (miqp) {
        const applied = result.execution_environment.identity.effective_settings["limits/gap"];
        assert.equal(applied, targetGap ?? 0.001);
        assert.equal(result.solution_evidence.settings.mip_gap, applied);
        record.effective_target_gap = applied;
        if (targetGap === 0) {
          assert.equal(record.status, "optimal");
          assert.equal(record.termination, "optimal");
          assert.equal(record.gap, 0);
        } else {
          assert.equal(record.status, "feasible");
          assert.equal(record.termination, "gaplimit");
          assert.ok(record.gap > 0 && record.gap <= applied);
        }
        assert.ok(Number.isFinite(record.best_bound));
      }
      return record;
    }

    async function checkMiqpSummary(surface, record) {
      const label = record.status === "feasible" ? "有可行解，未证明最优" : "已在求解器容差内证明最优";
      const heading = surface.getByText(label, {exact: true});
      await expect(heading).toBeVisible();
      await expect(surface.getByText("最优界 " + record.best_bound, {exact: true})).toBeVisible();
      await expect(surface.getByText("SCIP Gap " + (record.gap * 100).toPrecision(4) + "%", {exact: true})).toBeVisible();
      await expect(surface.getByText("停止原因 " + record.termination, {exact: true})).toBeVisible();
      await heading.scrollIntoViewIfNeeded();
    }

    async function runTrial(targetGap, screenshotName) {
      await setMipGap(page, targetGap);
      const run = await solveFromPage(page.getByTestId("model-test-run-button"), `/api/models/${modelId}/test-jobs`, targetGap, true);
      await expect(page.getByText("测试运行结果", {exact: true})).toBeVisible({timeout: 30000});
      if (miqp) await checkMiqpSummary(page, run);
      await screenshot(screenshotName);
      return run;
    }

    async function runFormal(targetGap, screenshotName) {
      await page.goto("/tasks?create=1&model=" + encodeURIComponent(modelId));
      const drawer = page.getByRole("dialog", {name: "创建求解任务"});
      await drawer.getByRole("button", {name: "下一步"}).click();
      await setMipGap(drawer, targetGap);
      await drawer.getByRole("button", {name: "下一步"}).click();
      await expect(drawer.getByText("参数检查通过，可以提交求解")).toBeVisible();
      const run = await solveFromPage(drawer.getByRole("button", {name: "提交求解并打开详情"}), "/api/tasks", targetGap, false);
      const detail = page.getByRole("dialog", {name: "任务 " + run.id});
      await expect(detail.locator(".task-detail-tabs > .ant-tabs-nav .ant-tabs-tab-active")).toContainText("优化结果");
      await expect(detail.getByText("目标函数值", {exact: true}).first()).toBeVisible();
      if (miqp) {
        await checkMiqpSummary(detail, run);
        if (run.gap > 0) {
          assert.ok(Math.abs(parseFloat(run.displayed_gap) / (100 * run.gap) - 1) < 0.001);
          await expect(detail.getByRole("cell", {name: run.displayed_gap, exact: true})).toBeVisible();
        }
      }
      await screenshot(screenshotName);
      return run;
    }

    async function runDebug(debug, targetGap, screenshotName) {
      await setMipGap(debug, targetGap);
      const run = await solveFromPage(debug.getByRole("button", {name: "发起测试调用"}), "/api/tasks", targetGap, true);
      await expect(debug.getByText(`任务编号：${run.id} · 状态：SUCCESS`, {exact: true})).toBeVisible();
      await screenshot(screenshotName);
      return run;
    }

    function observation(r) {
      assert.equal(r.problem_type, miqp ? "MIQP" : "QP");
      assert.equal(r.solver_name, miqp ? "SCIP" : "HiGHS");
      assert.equal(r.equivalent_reformulation, miqp);
      assert.ok(r.solver_status === "optimal" || miqp && r.solver_status === "feasible");
      if (miqp) {
        assert.deepEqual(Object.keys(r.variable_values).sort(), ["online", "power"]);
        assert.equal(r.variable_values.online.online, 1);
        assert.ok(Math.abs(r.variable_values.power.power - 1.3) < 1e-4);
        assert.ok(Math.abs(r.objective_value - 0.05) < 1e-7);
        assert.equal(r.constraint_violation_summary.max_integrality_violation, 0);
      } else {
        assert.ok(Math.abs(r.objective_value) < 1e-8);
        assert.ok(Math.abs(r.variable_values.power.power - 3) < 1e-5);
        assert.ok(Math.abs(r.variable_values.reserve.reserve - 1) < 1e-5);
      }
      assert.ok(r.solution_evidence.max_constraint_violation < 1e-6);
      return {id: r.job_id, type: r.problem_type, solver: r.solver_name, version: r.solver_version,
        interface: r.solver_interface, status: r.solver_status, termination: r.termination_condition,
        objective: r.objective_value, variables: r.variable_values, residual: r.solution_evidence.max_constraint_violation,
        seconds: r.solve_time, best_bound: r.best_bound, gap: r.mip_gap, displayed_gap: r.metrics.gap,
        reformulated: r.equivalent_reformulation,
        commit: r.execution_environment.platform_commit, dirty: r.execution_environment.working_tree_modified};
    }
    const evidence = {model: draft.id, tested_hash: testedHash, published_hash: published.content_hash, constraint, objective,
      trial, trial_zero: trialZero, formal, formal_zero: formalZero, service_default: serviceDefault, service_zero: serviceZero};
    await fs.writeFile(path.join(output, "ui.json"), JSON.stringify(evidence, null, 2) + "\n");
    console.log(JSON.stringify(evidence));
  } catch (error) {
    console.error(page.url(), (await page.locator("body").innerText()).slice(-6200));
    await screenshot("failure");
    throw error;
  } finally {
    await browser.close();
  }
}
main().catch(e => {console.error(e); process.exitCode = 1;});
