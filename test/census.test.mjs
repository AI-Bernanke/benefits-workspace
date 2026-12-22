// SSNs must never reach Claude or the saved census, however the file writes them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const src = await readFile(new URL("../app/census.js", import.meta.url), "utf8");
const Census = vm.runInNewContext(src + "\n;Census", { plural: (n, w) => n + " " + w + (n === 1 ? "" : "s"), console, document: { addEventListener() {} } });
const plan = cols => ({ tables: [{ table: 0, use: true, headerRow: 0, firstDataRow: 1, layout: "one_row_per_member", cols, nameOrder: "first_last", relationshipMap: { employee: "employee", spouse: "spouse" }, allEmployees: false, link: "employeeId", lineCol: null, lineMap: {}, fixedLine: "medical", coverages: [{ line: "medical", planCol: 5, tierCol: null, fixedPlan: null }], tierMap: {}, waived: [], dependents: [], skipIf: [] }] });

test("masks every common way of writing an SSN before Claude sees it", () => {
  const s = Census.describe({ name: "census", rows: [["Name", "Social Security No", "Note", "Zip", "Hired"], ["Ann", "123-45-6789", "ssn 234-56-7890 on file", "10001-1234", "2024-01-15"], ["Bob", "345 67 8901", "ok", "10001", "01/15/2024"], ["Cy", "12345678", "456789012", "10001", ""], ["Di", "6789", "", "10001", ""]] }, 0);
  for (const bad of ["123-45-6789", "234-56-7890", "345 67 8901", "12345678", "456789012", "6789"]) assert.ok(!s.includes(bad), bad);
  for (const kept of ["Ann", "10001-1234", "2024-01-15", "01/15/2024"]) assert.ok(s.includes(kept), kept);
});
test("matches families on SSNs but saves none, even when only some employee IDs are SSNs", () => {
  const rows = [["ID", "First", "Last", "DOB", "Relationship", "Plan"], ["E100", "Ann", "Lee", "1980-01-01", "Employee", "PPO"], ["E101", "Bob", "Ray", "1981-01-01", "Employee", "PPO"], ["E102", "Cy", "Fox", "1982-01-01", "Employee", "HMO 567-89-0123"], ["123-45-6789", "Di", "Orr", "1983-01-01", "Employee", "PPO"], ["123-45-6789", "Ed", "Orr", "1984-01-01", "Spouse", "PPO"]];
  const cols = { employeeId: 0, subscriberSsn: null, memberSsn: null, firstName: 1, lastName: 2, fullName: null, dob: 3, gender: null, relationship: 4, zip: null, state: null };
  const p = plan(cols), res = Census.applyPlan([{ name: "t", rows }], p), out = JSON.stringify(res);
  assert.ok(!/\d{3}-\d{2}-\d{4}/.test(out), out);
  const di = res.members.find(m => m.first === "Di"), ed = res.members.find(m => m.first === "Ed");
  assert.equal(di.fam, ed.fam); assert.equal(di.empId, ""); assert.equal(res.members.find(m => m.first === "Ann").empId, "E100");
});
