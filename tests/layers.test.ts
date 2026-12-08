import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Auditor, verifyEvidence } from '../src/casebook/audit.js';
import { reviewQueue } from '../src/casebook/summary.js';
import { collectPacket } from '../src/casebook/dossier.js';
import { reportDigest, applyReview, readReview } from '../src/casebook/review.js';
import { annotation, score } from '../src/casebook/annotations.js';
import { auditBatch, explainBatch, queueBatch } from '../src/io/workbench.js';
import { pair, sampleDictionary } from './support.js';

const auditor = new Auditor(sampleDictionary());

function audit(listing: string, certificate: string, caseId = 'layer-case') {
  const input = pair(listing, certificate, caseId);
  const report = auditor.audit(input);
  verifyEvidence(report, input);
  return { input, report };
}

test('同一部件内的本体、覆层、具名区域被分别绑定并保存层关系', () => {
  const { report } = audit(
    '主石为石英、未经注胶，厚度 3 毫米',
    '主石芯材为玻璃，表层覆石英，底面局部注胶',
    'composite-anchored'
  );
  assert.deepEqual(report.layerGraph.relations.map((edge) => [edge.type, edge.from, edge.to]), [
    ['covers', 'coating', 'core'],
    ['subordinate', 'bottom', 'core'],
    ['subordinate', 'top', 'core']
  ]);
  const cert = report.certificate;
  assert.deepEqual(cert.layerMentions.map((mention) => [mention.code, mention.role, mention.span.text, mention.extent]), [
    ['core', 'body', '芯材', 'complete'],
    ['coating', 'coating', '表层', 'complete'],
    ['bottom', 'region', '底面', 'local']
  ]);
  assert.deepEqual(cert.claims.map((claim) => [claim.id, claim.part, claim.layer, claim.extent ?? 'complete']), [
    ['c1', 'main', 'core', 'complete'],
    ['c2', 'main', 'coating', 'complete'],
    ['c3', 'main', 'bottom', 'local']
  ]);
  const [material, denial, thickness] = report.comparisons;
  assert.equal(material.claimId, report.listing.claims[0].id);
  assert.equal(material.scope.label, '主石·整体');
  assert.equal(material.result, 'inconclusive');
  assert.deepEqual(material.evidence.sort(), ['c1', 'c2']);
  const coreLink = material.links.find((link) => link.claimId === 'c1')!;
  const coatLink = material.links.find((link) => link.claimId === 'c2')!;
  assert.equal(coreLink.coverage, 'partial');
  assert.equal(coreLink.finding, 'contradicted');
  assert.match(coreLink.rule, /互斥义项/);
  assert.equal(coatLink.coverage, 'partial');
  assert.equal(coatLink.finding, 'supported');
  assert.equal(coatLink.certLayerName, '覆层');
  assert.equal(coatLink.certLabel, '表层');
  assert.match(material.reason, /芯材/);
  assert.match(material.reason, /覆层（表层）/);

  // 底面的局部注胶反证主石整体的“未经注胶”，但不得被解释成每一处都注胶。
  assert.equal(denial.result, 'contradicted');
  assert.deepEqual(denial.evidence, ['c3']);
  const bottomLink = denial.links.find((link) => link.claimId === 'c3')!;
  assert.equal(bottomLink.coverage, 'universal');
  assert.equal(bottomLink.certLayer, 'bottom');
  assert.match(denial.reason, /反证位于底面/);

  assert.equal(thickness.result, 'inconclusive');
  assert.deepEqual(thickness.evidence, []);
  assert.equal(report.decision, 'mismatch');
});

test('证书未点名部件的层陈述按同案唯一部件对齐，对齐关系显式留痕且仍可校验', () => {
  const { report } = audit(
    '主石为石英、未经注胶，厚度 3 毫米',
    '芯材为玻璃，表层覆石英，底面局部注胶',
    'composite-exact'
  );
  const material = report.comparisons[0];
  assert.ok(material.links.every((link) => link.aligned === true));
  assert.equal(material.links[0].certPart, 'item');
  const denial = report.comparisons[1];
  assert.equal(denial.result, 'contradicted');
  assert.equal(denial.links[0].aligned, true);
  const packet = collectPacket(report, pair('主石为石英、未经注胶，厚度 3 毫米',
    '芯材为玻璃，表层覆石英，底面局部注胶', 'composite-exact'));
  const verdict = packet.verdicts.find((row) => row.claimId === denial.claimId)!;
  assert.deepEqual(verdict.evidence, ['c3']);
});

test('整体声称未经处理时，证书列明的任意一处处理都是反证（含跨部件）', () => {
  const a = audit('本饰品整件未经处理。', '主石底面局部注胶。', 'global-item');
  const blanket = a.report.comparisons[0];
  assert.equal(a.report.listing.claims[0].blanket, true);
  assert.equal(a.report.listing.claims[0].feature, 'treatment');
  assert.equal(blanket.result, 'contradicted');
  assert.deepEqual(blanket.evidence, ['c1']);
  assert.match(blanket.reason, /任意一处处理都是反证/);
  assert.equal(blanket.links[0].crossPart, true);

  const b = audit('整件未经任何处理。', '配石见注胶，主石为玻璃。', 'global-parts');
  const global = b.report.comparisons[0];
  assert.equal(global.result, 'contradicted');
  assert.deepEqual(global.evidence, ['c1']);
  assert.equal(global.links[0].certPart, 'accent');
  assert.equal(global.links[0].crossPart, true);
  verifyEvidence(b.report, b.input);
});

test('文案只否认表层处理、证书只交代底面时，表层声明既不被肯定也不被否定', () => {
  const { report } = audit('主石表层未经注胶。', '主石底面局部注胶。', 'surface-only');
  const cmp = report.comparisons[0];
  assert.equal(cmp.scope.label, '主石·覆层（表层）');
  assert.equal(cmp.result, 'inconclusive');
  assert.deepEqual(cmp.evidence, ['c1']);
  assert.match(cmp.reason, /只否认表层范围/);
  assert.match(cmp.reason, /证书仅在底面/);
  assert.match(cmp.reason, /未交代表层/);
  const link = cmp.links[0];
  assert.equal(link.coverage, 'separate');
  // 属性值层面确实互斥，但范围不同，机器不得据此下冲突结论。
  assert.equal(link.finding, 'contradicted');
  assert.equal(report.decision, 'review');

  // 同一层的明确检出仍然构成反证；同一层的同类否认则支持。
  const sameLayerHit = audit('主石表层未经注胶。', '主石表层见注胶。', 'surface-hit');
  assert.equal(sameLayerHit.report.comparisons[0].result, 'contradicted');
  const sameLayerDenial = audit('主石表层未经注胶。', '主石表层未见注胶。', 'surface-denied');
  assert.equal(sameLayerDenial.report.comparisons[0].result, 'supported');
});

test('证书只核验覆层时，报告与外发证据包都保留覆层名称和原文层位', () => {
  const { report } = audit('主石材质为石英。', '主石表层覆石英。', 'coating-only');
  const cmp = report.comparisons[0];
  assert.equal(cmp.result, 'inconclusive');
  const link = cmp.links[0];
  assert.equal(link.coverage, 'partial');
  assert.equal(link.certLayer, 'coating');
  assert.equal(link.certLayerName, '覆层');
  assert.equal(link.certLabel, '表层');
  assert.match(cmp.reason, /覆层（表层）/);

  const input = pair('主石材质为石英。', '主石表层覆石英。', 'coating-only');
  const packet = collectPacket(report, input);
  const serialized = JSON.stringify(packet);
  assert.ok(serialized.includes('覆层'));
  assert.ok(serialized.includes('表层'));
  const certRef = packet.references.find((row) => row.side === 'certificate' && row.claimId === 'c1')!;
  assert.equal(certRef.layer, 'coating');
  assert.equal(certRef.layerSpan?.text, '表层');
  assert.ok(packet.layerGraph.nodes.some((node) => node.code === 'coating' && node.label === '覆层'));
});

test('带层名的厚度与整件厚度同单位也不能互换，同层别名之间仍可比较', () => {
  const blocked = audit('主石厚度3毫米。', '主石覆层厚度0.1毫米。', 'thickness-scope');
  const cmp = blocked.report.comparisons[0];
  assert.equal(blocked.report.certificate.claims[0].unit, 'um');
  assert.equal(blocked.report.listing.claims[0].unit, 'um');
  assert.equal(cmp.result, 'inconclusive');
  assert.match(cmp.reason, /不能互换/);
  assert.equal(cmp.links[0].finding, 'inconclusive');
  assert.equal(cmp.links[0].coverage, 'partial');

  const sameLayer = audit('主石覆层厚度0.2毫米。', '主石表层厚度0.2毫米。', 'thickness-same');
  const ok = sameLayer.report.comparisons[0];
  assert.equal(ok.scope.layer, 'coating');
  assert.equal(ok.result, 'supported');
  assert.deepEqual(ok.evidence, ['c1']);
  assert.equal(ok.links[0].coverage, 'direct');
});

test('范围无从认定的复合用语在原文位置进入待核实队列', () => {
  const listingCase = auditor.audit(pair('主石为复合石英。', '主石为石英。', 'composite-l'));
  const certCase = auditor.audit(pair('主石为石英。', '主石为石英复合材质。', 'composite-c'));
  const listingIssue = listingCase.listing.issues.find((issue) => issue.rule === 'unresolved-scope')!;
  const certIssue = certCase.certificate.issues.find((issue) => issue.rule === 'unresolved-scope')!;
  assert.equal(listingIssue.span?.text, '复合石英');
  assert.equal(certIssue.span?.text, '石英复合');
  assert.equal(listingCase.decision, 'review');
  assert.equal(certCase.decision, 'review');

  const queue = reviewQueue([listingCase, certCase], 20);
  assert.equal(queue.categories['scope-uncertain'], 2);
  const scopeItems = queue.items.filter((item) => item.reason === 'scope-uncertain');
  assert.deepEqual(scopeItems.map((item) => [item.caseId, item.span?.text]), [
    ['composite-c', '石英复合'], ['composite-l', '复合石英']
  ]);
  assert.ok(scopeItems.every((item) => item.priority === 2));
});

test('局部检出不得被泛化成整个部件的肯定结论', () => {
  const { report } = audit('主石经注胶。', '主石底面局部注胶。', 'local-generalize');
  const cmp = report.comparisons[0];
  assert.equal(report.certificate.claims[0].extent, 'local');
  assert.equal(cmp.result, 'inconclusive');
  assert.notEqual(cmp.result, 'supported');
  assert.equal(cmp.links[0].coverage, 'partial');
  assert.equal(cmp.links[0].finding, 'supported');
  assert.match(cmp.reason, /部分/);
});

test('复核可按范围选用链接中的证书证据，并继续受报告指纹与部件约束', () => {
  const input = pair('主石表层未经注胶。', '主石底面局部注胶。', 'surface-review');
  const report = auditor.audit(input);
  const fingerprint = reportDigest(report);
  const review = readReview({
    caseId: 'surface-review', reportDigest: fingerprint, reviewer: 'scope-editor',
    changes: [{
      claimId: 'c1', outcome: 'inconclusive',
      reason: '表层否认与底面检出范围不同，留待实物复核', evidence: ['c1']
    }]
  });
  const decided = applyReview(report, review);
  assert.equal(decided.status, 'review');
  assert.equal(decided.decisions[0].result, 'inconclusive');
  assert.equal(decided.decisions[0].reason, '表层否认与底面检出范围不同，留待实物复核');

  // 不属于该声明范围链接的证据仍被拒绝。
  const other = auditor.audit(pair('主石材质为翡翠，配石材质为玻璃。', '主石材质玉石。配石材质玻璃。', 'review-guard'));
  const fp2 = reportDigest(other);
  assert.throws(() => applyReview(other, readReview({
    caseId: 'review-guard', reportDigest: fp2, reviewer: 'r',
    changes: [{ claimId: 'c1', outcome: 'inconclusive', reason: 'x', evidence: ['c2'] }]
  })), /同一部件/);
});

test('人工标注支持层坐标并按层范围精确评分', () => {
  const item = pair('主石覆层厚度0.2毫米。', '主石表层厚度0.2毫米。', 'layer-gold');
  const report = auditor.audit(item);
  const marked = annotation({
    caseId: 'layer-gold', listingVersion: item.listingVersion, certificateVersion: item.certificateVersion,
    labels: [{
      feature: 'size', mode: 'asserted', start: 6, end: 11, part: 'main', layer: 'coating', outcome: 'supported'
    }]
  });
  const result = score([report], [marked]);
  assert.deepEqual(result.claims, { expected: 1, predicted: 1, exact: 1 });
  assert.deepEqual(result.comparisons, { expected: 1, predicted: 1, exact: 1 });
  assert.equal(result.errors.length, 0);
});

test('随仓库提供的复合材料批次可走完整工作台并在报告中看到实际范围', async () => {
  const output = (await auditBatch('fixtures/layer-cases.jsonl', 'fixtures/dictionary.json'))
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(output[0].summary.accepted, 10);
  assert.equal(output[0].summary.rejected, 0);
  const byCase = new Map(output.slice(1).filter((row) => row.type === 'report').map((row) => [row.report.caseId, row.report]));
  assert.equal(byCase.size, 10);
  assert.equal(byCase.get('surface-denial-vs-bottom').comparisons[0].result, 'inconclusive');
  assert.equal(byCase.get('layer-thickness-not-interchangeable').comparisons[0].result, 'inconclusive');
  assert.equal(byCase.get('global-untreated-item').comparisons[0].result, 'contradicted');
  const queue = JSON.parse(await queueBatch('fixtures/layer-cases.jsonl', 'fixtures/dictionary.json', 50));
  assert.equal(queue.categories['scope-uncertain'], 2);
  const explain = JSON.parse(await explainBatch('fixtures/layer-cases.jsonl', 'fixtures/dictionary.json', 'coating-only-cert', 'c1'));
  assert.match(explain.verdict.explanation, /覆层/);
  assert.equal(explain.certificate.refs[0].layer, 'coating');
});
