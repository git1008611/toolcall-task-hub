// D2 验收脚本：node scripts/d2-acceptance.mjs
// 覆盖设计文档 D2 完成标志 + 权限矩阵 + 审计 + 幂等 + 校验层
const BASE = "http://127.0.0.1:8080";
const results = [];
let seq = 0;
function check(name, cond, extra = "") {
  seq++;
  results.push({ name, pass: !!cond, extra });
  console.log((cond ? "PASS" : "FAIL") + " #" + seq + " " + name + (cond ? "" : "  << " + extra));
}
async function req(method, path, { token, body, headers } = {}) {
  const h = { ...(headers || {}) };
  if (token) h["Authorization"] = "Bearer " + token;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null;
  try { j = await r.json(); } catch {}
  return { status: r.status, j };
}
async function login(username) {
  const r = await req("POST", "/api/auth/login", { body: { username, password: "123456" } });
  if (r.status !== 200 || r.j?.code !== 0) throw new Error("login failed: " + username + " " + JSON.stringify(r.j));
  return { token: r.j.data.token, id: r.j.data.user.id };
}
const S = Date.now();
const zhang = await login("zhangsan");
const li = await login("lisi");
const admin = await login("admin");

// 1. 未认证 401
{
  const r = await req("GET", "/api/tasks");
  check("未认证访问列表 → 401/40101", r.status === 401 && r.j?.code === 40101, JSON.stringify(r.j));
}
// 2. 创建 + 幂等键
const title = "D2验收任务_" + S;
const idemKey = "d2-" + S;
let T;
{
  const r = await req("POST", "/api/tasks", { token: zhang.token, body: { title, priority: "HIGH", description: "幂等验证" }, headers: { "Idempotency-Key": idemKey } });
  T = r.j?.data?.id;
  check("创建任务 → 200 TODO v0", r.status === 200 && r.j?.code === 0 && r.j?.data?.status === "TODO" && r.j?.data?.version === 0, JSON.stringify(r.j));
}
// 3. 同幂等键重复创建 → 回放同一条
{
  const r = await req("POST", "/api/tasks", { token: zhang.token, body: { title, priority: "HIGH", description: "幂等验证" }, headers: { "Idempotency-Key": idemKey } });
  check("同 Idempotency-Key 重放 → deduplicated 且同 id", r.status === 200 && r.j?.data?.deduplicated === true && r.j?.data?.id === T, JSON.stringify(r.j));
  const cnt = await req("GET", "/api/tasks?keyword=" + encodeURIComponent(title) + "&size=100", { token: admin.token });
  check("库中该标题仅 1 条", cnt.j?.data?.total === 1, "total=" + cnt.j?.data?.total);
}
// 4. 并发同幂等键创建 → 只建一条
{
  const k2 = "d2-conc-" + S;
  const t2 = "D2并发幂等_" + S;
  const body = { title: t2, priority: "LOW" };
  const [a, b] = await Promise.all([
    req("POST", "/api/tasks", { token: zhang.token, body, headers: { "Idempotency-Key": k2 } }),
    req("POST", "/api/tasks", { token: zhang.token, body, headers: { "Idempotency-Key": k2 } }),
  ]);
  const okA = a.j?.code === 0, okB = b.j?.code === 0;
  const sameId = okA && okB ? a.j.data.id === b.j.data.id : true;
  const cnt = await req("GET", "/api/tasks?keyword=" + encodeURIComponent(t2) + "&size=100", { token: admin.token });
  check("并发同键创建 → 至多一成功或同 id，且库中仅 1 条", (okA || okB) && sameId && cnt.j?.data?.total === 1,
    JSON.stringify({ a: a.j?.code, b: b.j?.code, total: cnt.j?.data?.total }));
}
// 5. DataScope：lisi 看不到 zhangsan 的私有任务；admin 全量
{
  const r = await req("GET", "/api/tasks/" + T, { token: li.token });
  check("lisi 查看他人私有任务详情 → 40401", r.status === 404 && r.j?.code === 40401, JSON.stringify(r.j));
  // 种子 12 条 creator 全是 zhangsan，须用 admin 新建无关任务才能区分 DataScope
  const priv = await req("POST", "/api/tasks", { token: admin.token, body: { title: "D2管理私有_" + S } });
  const pid = priv.j?.data?.id;
  const zl = await req("GET", "/api/tasks?size=100", { token: zhang.token });
  const al = await req("GET", "/api/tasks?size=100", { token: admin.token });
  check("DataScope：admin 全量 > zhangsan 可见量", al.j?.data?.total > zl.j?.data?.total, "admin=" + al.j?.data?.total + " zhang=" + zl.j?.data?.total);
  const zSee = await req("GET", "/api/tasks/" + pid, { token: zhang.token });
  check("zhangsan 查看 admin 私有任务 → 40401", zSee.status === 404 && zSee.j?.code === 40401, JSON.stringify(zSee.j));
  const allVisible = zl.j?.data?.list.every(t => t.creatorId === zhang.id || t.assigneeId === zhang.id);
  check("zhangsan 列表全部为本人创建/负责", allVisible, "");
}
// 6. transitions 单一事实来源
{
  const r = await req("GET", "/api/tasks/" + T + "/transitions", { token: zhang.token });
  const allowed = r.j?.data?.allowed || [];
  check("TODO transitions = [IN_PROGRESS, CANCELLED]", r.j?.data?.current === "TODO" && allowed.length === 2 && allowed.includes("IN_PROGRESS") && allowed.includes("CANCELLED"), JSON.stringify(r.j?.data));
}
// 7. 非法迁移 TODO→CLOSED → 40001 + 结构化 data
{
  const r = await req("PATCH", "/api/tasks/" + T + "/status", { token: zhang.token, body: { to: "CLOSED", from: "TODO", version: 0 } });
  const d = r.j?.data || {};
  check("TODO→CLOSED → 40001 带 from/to/allowed", r.status === 400 && r.j?.code === 40001 && d.from === "TODO" && d.to === "CLOSED" && Array.isArray(d.allowed), JSON.stringify(r.j));
}
// 8. 并发状态变更：两请求同 from/version 只有一成功
{
  const c = await req("POST", "/api/tasks", { token: zhang.token, body: { title: "D2并发状态_" + S } });
  const cid = c.j.data.id;
  const body = { to: "IN_PROGRESS", from: "TODO", version: 0 };
  const [a, b] = await Promise.all([
    req("PATCH", "/api/tasks/" + cid + "/status", { token: zhang.token, body }),
    req("PATCH", "/api/tasks/" + cid + "/status", { token: zhang.token, body }),
  ]);
  const codes = [a.j?.code, b.j?.code].sort();
  const wins = [a, b].filter(x => x.j?.code === 0).length;
  check("并发 TODO→IN_PROGRESS 恰好一成功，另一 40901", wins === 1 && codes.includes(40901), JSON.stringify([a.j?.code, b.j?.code]));
}
// 9. 合法迁移 + 同状态幂等（200 不写事件不动 version）
{
  const r = await req("PATCH", "/api/tasks/" + T + "/status", { token: zhang.token, body: { to: "IN_PROGRESS", from: "TODO", version: 0 } });
  check("TODO→IN_PROGRESS → 200 v1", r.status === 200 && r.j?.data?.status === "IN_PROGRESS" && r.j?.data?.version === 1, JSON.stringify(r.j));
  const evBefore = (await req("GET", "/api/tasks/" + T + "/events", { token: zhang.token })).j.data.length;
  const r2 = await req("PATCH", "/api/tasks/" + T + "/status", { token: zhang.token, body: { to: "IN_PROGRESS", from: "IN_PROGRESS", version: 1 } });
  const evAfter = (await req("GET", "/api/tasks/" + T + "/events", { token: zhang.token })).j.data.length;
  check("同状态变更 → 200 幂等，version 不变、不写事件", r2.status === 200 && r2.j?.data?.version === 1 && evAfter === evBefore, JSON.stringify({ v: r2.j?.data?.version, evBefore, evAfter }));
}
// 10. 指派 + 权限矩阵
{
  const bad = await req("PATCH", "/api/tasks/" + T + "/assignee", { token: zhang.token, body: { assigneeId: 99999 } });
  check("指派不存在的用户 → 40002", bad.status === 400 && bad.j?.code === 40002, JSON.stringify(bad.j));
  const r = await req("PATCH", "/api/tasks/" + T + "/assignee", { token: zhang.token, body: { assigneeId: li.id } });
  check("创建者指派 lisi → 200", r.status === 200 && r.j?.data?.assigneeId === li.id, JSON.stringify(r.j));
  const see = await req("GET", "/api/tasks/" + T, { token: li.token });
  check("指派后 lisi 可见详情", see.status === 200 && see.j?.code === 0, JSON.stringify(see.j));
  const edit = await req("PUT", "/api/tasks/" + T, { token: li.token, body: { title: "lisi试图改标题" } });
  check("负责人编辑 → 40301", edit.status === 403 && edit.j?.code === 40301, JSON.stringify(edit.j));
  const cancel = await req("PATCH", "/api/tasks/" + T + "/status", { token: li.token, body: { to: "CANCELLED" } });
  check("负责人取消 → 40301", cancel.status === 403 && cancel.j?.code === 40301, JSON.stringify(cancel.j));
  const start = await req("PATCH", "/api/tasks/" + T + "/status", { token: li.token, body: { to: "DONE", from: "IN_PROGRESS" } });
  check("负责人改状态 IN_PROGRESS→DONE → 200", start.status === 200 && start.j?.data?.status === "DONE", JSON.stringify(start.j));
}
// 11. 编辑 + EDIT 审计
{
  const r = await req("PUT", "/api/tasks/" + T, { token: zhang.token, body: { priority: "LOW", description: "改过的描述" } });
  check("创建者编辑 → 200 priority=LOW", r.status === 200 && r.j?.data?.priority === "LOW", JSON.stringify(r.j));
}
// 12. 提醒 + 事件时间线
{
  const r = await req("POST", "/api/tasks/" + T + "/remind", { token: li.token });
  check("负责人提醒 → 200 reminded", r.status === 200 && r.j?.data?.reminded === true, JSON.stringify(r.j));
  const ev = await req("GET", "/api/tasks/" + T + "/events", { token: zhang.token });
  const types = ev.j.data.map(e => e.eventType);
  const need = ["CREATE", "STATUS_CHANGE", "ASSIGN", "EDIT", "REMIND"];
  check("时间线含 CREATE/STATUS_CHANGE/ASSIGN/EDIT/REMIND", need.every(t => types.includes(t)), JSON.stringify(types));
  check("审计 source=WEB 且 operator 有名字", ev.j.data.every(e => e.source === "WEB" && e.operatorName), JSON.stringify(ev.j.data[0]));
  const sc = ev.j.data.filter(e => e.eventType === "STATUS_CHANGE");
  check("STATUS_CHANGE 记录 from/to", sc.every(e => e.fromStatus && e.toStatus), JSON.stringify(sc));
}
// 13. 完整生命周期 DONE→CLOSED 终态
{
  const r = await req("PATCH", "/api/tasks/" + T + "/status", { token: zhang.token, body: { to: "CLOSED", from: "DONE" } });
  check("DONE→CLOSED → 200 且 closedAt 打点", r.status === 200 && r.j?.data?.status === "CLOSED" && r.j?.data?.closedAt, JSON.stringify(r.j));
  const r2 = await req("PATCH", "/api/tasks/" + T + "/status", { token: zhang.token, body: { to: "IN_PROGRESS", from: "CLOSED" } });
  check("CLOSED 终态迁出 → 40001 allowed=[]", r2.status === 400 && r2.j?.code === 40001 && r2.j?.data?.allowed?.length === 0, JSON.stringify(r2.j));
}
// 14. CANCELLED 恢复链路 + 权限
{
  const c = await req("POST", "/api/tasks", { token: zhang.token, body: { title: "D2取消恢复_" + S } });
  const cid = c.j.data.id;
  const r1 = await req("PATCH", "/api/tasks/" + cid + "/status", { token: zhang.token, body: { to: "CANCELLED", from: "TODO", version: 0 } });
  const r2 = await req("PATCH", "/api/tasks/" + cid + "/status", { token: zhang.token, body: { to: "TODO", from: "CANCELLED", version: 1 } });
  check("TODO→CANCELLED→TODO 恢复链路 → 200", r1.j?.code === 0 && r2.j?.code === 0 && r2.j?.data?.status === "TODO", JSON.stringify([r1.j?.code, r2.j?.code]));
}
// 15. 语法层校验
{
  const r1 = await req("POST", "/api/tasks", { token: zhang.token, body: { title: "" } });
  check("空标题 → 40002 字段级 message", r1.status === 400 && r1.j?.code === 40002 && r1.j?.data?.title, JSON.stringify(r1.j));
  const r2 = await req("POST", "/api/tasks", { token: zhang.token, body: { title: "x", priority: "URGENT" } });
  check("非法 priority → 40002", r2.status === 400 && r2.j?.code === 40002, JSON.stringify(r2.j));
  const r3 = await req("PATCH", "/api/tasks/" + T + "/status", { token: zhang.token, body: { to: "FINISHED" } });
  check("非法状态值 → 40002 带 allowed", r3.status === 400 && r3.j?.code === 40002 && Array.isArray(r3.j?.data?.allowed), JSON.stringify(r3.j));
}
// 16. 筛选 + 分页 + /api/users
{
  const r = await req("GET", "/api/tasks?status=TODO&priority=HIGH&page=1&size=5", { token: admin.token });
  const d = r.j?.data;
  check("筛选分页信封 list/total/page/size", Array.isArray(d?.list) && typeof d?.total === "number" && d?.page === 1 && d?.size === 5 && d?.list.length <= 5, JSON.stringify(d && { total: d.total, n: d.list.length }));
  check("筛选结果全部 TODO+HIGH", d.list.every(t => t.status === "TODO" && t.priority === "HIGH"), "");
  const u = await req("GET", "/api/users?keyword=" + encodeURIComponent("李"), { token: zhang.token });
  check("/api/users 姓名解析只返回 id/displayName", u.j?.code === 0 && u.j.data.length >= 1 && u.j.data.every(x => x.id && x.displayName && Object.keys(x).length === 2), JSON.stringify(u.j?.data));
}
// 17. 过期 from（stale）→ 40901
{
  const c = await req("POST", "/api/tasks", { token: zhang.token, body: { title: "D2过期from_" + S } });
  const cid = c.j.data.id;
  await req("PATCH", "/api/tasks/" + cid + "/status", { token: zhang.token, body: { to: "IN_PROGRESS", from: "TODO", version: 0 } });
  const r = await req("PATCH", "/api/tasks/" + cid + "/status", { token: zhang.token, body: { to: "DONE", from: "TODO", version: 0 } });
  check("过期 from/version → 40901", r.status === 409 && r.j?.code === 40901, JSON.stringify(r.j));
}

const passed = results.filter(r => r.pass).length;
console.log("\n==== D2 验收: " + passed + "/" + results.length + " 通过 ====");
if (passed !== results.length) {
  console.log("失败项: " + results.filter(r => !r.pass).map(r => r.name).join(" | "));
  process.exit(1);
}
