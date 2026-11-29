// T17/G1：审计路由契约——来自当前 routes.ts，不要求已删除的 /library；运营端审计脚本与 Makefile 门就位。
import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../..", import.meta.url).pathname;

test("审计路由来自当前 routes.ts 且不要求旧 library", () => {
  const source = readFileSync(`${root}uwork-client/frontend/src/renderer/src/routes.ts`, "utf8");
  const audit = readFileSync(`${root}scripts/dom-audit.js`, "utf8");
  assert.match(source, /\/settings\/capabilities/);
  assert.match(source, /\/settings\/experts/);
  assert.doesNotMatch(audit, /\/library/);
  assert.match(audit, /\/settings\/capabilities\?qa=/);
  assert.match(audit, /\/settings\/experts\?qa=/);
});

test("运营端浏览器审计脚本就位且显式凭证", () => {
  const path = `${root}scripts/console-dom-audit.js`;
  assert.ok(existsSync(path), "缺少 scripts/console-dom-audit.js");
  const script = readFileSync(path, "utf8");
  assert.match(script, /CONSOLE_OPS_TOKEN/);
  assert.match(script, /CONSOLE_UI_AUDIT_URL/);
  for (const route of ["/ops/overview", "/ops/models", "/ops/settings/auth", "/ops/settings/mail", "/ops/orgs/migration", "/ops/ineffectiveness", "/ops/migration/experts"]) {
    assert.ok(script.includes(route), `缺少审计路由 ${route}`);
  }
});

test("Makefile 提供 console-ui-audit 且不入默认 check", () => {
  const makefile = readFileSync(`${root}Makefile`, "utf8");
  assert.match(makefile, /console-ui-audit:/);
  assert.match(makefile, /^\.PHONY:.*console-ui-audit/m);
  const checkLine = makefile.split("\n").find((line) => line.startsWith("check:"));
  assert.ok(checkLine !== undefined && !checkLine.includes("console-ui-audit"), "console-ui-audit 不得进入默认 check");
});
