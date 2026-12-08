import assert from 'node:assert/strict';
import { auditBatch, searchBatch, queueBatch, explainBatch } from './io/workbench.js';
import type { AuditReport } from './casebook/audit.js';

const dictionary = 'fixtures/dictionary.json';
const input = 'fixtures/cases.jsonl';
const result = await auditBatch(input,dictionary);
const [header,...rows] = result.trim().split('\n').map((line) => JSON.parse(line));
assert.equal(header.summary.accepted,4);
assert.equal(header.summary.rejected,0);
const green = rows.find((row) => row.report.caseId === 'green-main').report;
assert.equal(green.decision,'consistent');
assert.equal(green.totals.supported,4);
const carat = rows.find((row) => row.report.caseId === 'exact-carat').report;
assert.equal(carat.decision,'mismatch');
assert.equal(carat.totals.contradicted,2);
const uncertain = rows.find((row) => row.report.caseId === 'uncertain-look').report;
assert.equal(uncertain.decision,'review');
assert.equal(uncertain.listing.claims[0].mode,'quoted');
const index = JSON.parse(await searchBatch(input,dictionary,'硬玉',
  { caseId:'green-main', side:'certificate', limit:5 }));
assert.equal(index.hits[0].caseId,'green-main');
assert.ok(index.hits[0].matched.includes('@jada'));
assert.match(index.hits[0].span.text,/翡翠/);
process.stdout.write(JSON.stringify(header.summary,null,2) + '\n');

// 复合饰品层范围核对：本体/覆层/具名区域绑定、四条裁定规则与待核实入口。
const layerInput = 'fixtures/layer-cases.jsonl';
const layerOutput = (await auditBatch(layerInput,dictionary)).trim().split('\n')
  .map((line) => JSON.parse(line));
const layerHeader = layerOutput[0];
assert.equal(layerHeader.summary.accepted,10);
assert.equal(layerHeader.summary.rejected,0);
const layerReports = new Map<string, AuditReport>(layerOutput.slice(1)
  .filter((row: { type?: string }) => row.type === 'report')
  .map((row: { report: AuditReport }) => [row.report.caseId, row.report] as [string, AuditReport]));
const anchored = layerReports.get('composite-anchored')!;
assert.ok(anchored);
assert.equal(anchored.layerGraph.relations.some((edge) =>
  edge.type === 'covers' && edge.from === 'coating' && edge.to === 'core'), true);
const material = anchored.comparisons.find((row) => row.claimId === anchored.listing.claims[0].id)!;
assert.ok(material);
assert.equal(material.result,'inconclusive');
assert.deepEqual(material.links.map((link) => [link.certLayer,link.coverage,link.finding]), [
  ['core','partial','contradicted'], ['coating','partial','supported']
]);
const denial = anchored.comparisons.find((row) => row.claimId === anchored.listing.claims[1].id)!;
assert.ok(denial);
assert.equal(denial.result,'contradicted');
assert.equal(denial.evidence[0],'c3');
assert.match(denial.reason,/反证位于底面/);
assert.equal(layerReports.get('global-untreated-item')!.comparisons[0].result,'contradicted');
const surface = layerReports.get('surface-denial-vs-bottom')!.comparisons[0];
assert.equal(surface.result,'inconclusive');
assert.match(surface.reason,/不能据此肯定或否定/);
assert.equal(surface.links[0].coverage,'separate');
const coatingOnly = layerReports.get('coating-only-cert')!.comparisons[0];
assert.match(coatingOnly.reason,/覆层（表层）/);
const thickness = layerReports.get('layer-thickness-not-interchangeable')!.comparisons[0];
assert.equal(thickness.result,'inconclusive');
assert.match(thickness.reason,/不能互换/);
const queue = JSON.parse(await queueBatch(layerInput,dictionary,50)) as {
  categories: Record<string, number>;
  items: Array<{ reason: string; span?: { text?: string } }>;
};
assert.equal(queue.categories['scope-uncertain'],2);
assert.deepEqual(queue.items.filter((item) => item.reason === 'scope-uncertain')
  .map((item) => item.span?.text).sort(), ['复合石英','石英复合']);
const packet = JSON.parse(await explainBatch(layerInput,dictionary,'coating-only-cert','c1')) as {
  verdict: { explanation: string };
  certificate: { refs: Array<{ layer: string | null }> };
};
assert.match(packet.verdict.explanation,/覆层/);
assert.equal(packet.certificate.refs[0].layer,'coating');
process.stdout.write(JSON.stringify({
  acceptance: 'layer-scope-ok',
  layerAccepted: layerHeader.summary.accepted,
  layerTotals: layerHeader.summary.totals,
  scopeUncertain: queue.categories['scope-uncertain']
}, null, 2) + '\n');
