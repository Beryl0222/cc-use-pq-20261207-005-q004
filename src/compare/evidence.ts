import type { Claim, Extraction } from '../claims/model.js';
import type { Lexicon } from '../text/lexicon.js';
import { LayerGraph, classifyScope } from '../claims/layers.js';
import type { ScopeCoverage } from '../claims/layers.js';
import { contained, disjoint, joinRanges } from './ranges.js';

export type Relation = 'supported' | 'contradicted' | 'inconclusive' | 'unasserted';
export type Coverage = ScopeCoverage | 'cross-part';

export interface ScopeDescriptor {
  part: string | null;
  layer: string | null;
  extent: 'complete' | 'local';
  blanket: boolean;
  /** 供报告与外发摘要直接阅读的实际比较范围，例如“主石·覆层（表层）”。 */
  label: string;
}

export interface ScopeLink {
  /** 指向证书声明编号。 */
  claimId: string;
  /** 该证书陈述相对于商品声明的范围关系。 */
  coverage: Coverage;
  /** 忽略层范围时，属性值本身的核对倾向，供编辑辨认直接支持/部分覆盖/实际冲突。 */
  finding: Relation;
  rule: string;
  certPart: string | null;
  certLayer: string | null;
  /** 层名的原文写法（如“表层”）。 */
  certLabel: string;
  /** 词表登记的层名称（如“覆层”），保证外发摘要不丢失层名。 */
  certLayerName: string;
  /** 跨部件的同案范围对齐（证书未点名部件的层陈述对齐到唯一部件）。 */
  aligned: boolean;
  /** 整体未经处理声明触达其他部件的处理证据。 */
  crossPart: boolean;
}

export interface Comparison {
  claimId: string;
  part: string | null;
  layer: string | null;
  feature: Claim['feature'];
  result: Relation;
  evidence: string[];
  reason: string;
  scope: ScopeDescriptor;
  links: ScopeLink[];
}

type Directed = Exclude<Relation, 'unasserted'>;
type Proof = { relation: Directed; rule: string };
const active = (claim: Claim) => claim.mode === 'asserted' ||
  claim.mode === 'denied' || claim.mode === 'alternatives';
const uniqueFeature = new Set(['material', 'origin']);

function categorical(listing: Claim, certificate: Claim, dictionary: Lexicon): Proof {
  const forward = (actual: string, declared: string) => dictionary.entails(actual, declared);
  const compatible = (actual: string, declared: string) => forward(actual, declared) || forward(declared, actual);
  const allCertificateInside = certificate.values.every((actual) =>
    listing.values.some((declared) => forward(actual, declared)));
  const allListingInside = listing.values.every((declared) =>
    certificate.values.some((actual) => forward(declared, actual)));
  const anyCompatible = certificate.values.some((actual) =>
    listing.values.some((declared) => compatible(actual, declared)));

  if (listing.mode === 'denied') {
    if (certificate.mode === 'denied' && allListingInside) {
      return { relation: 'supported', rule: '同类否认' };
    }
    if (certificate.mode !== 'denied' && allCertificateInside) {
      return { relation: 'contradicted', rule: '检出已否认的属性' };
    }
    if (certificate.mode !== 'denied' && uniqueFeature.has(listing.feature) && !anyCompatible) {
      return { relation: 'supported', rule: '互斥结果排除该属性' };
    }
    return { relation: 'inconclusive', rule: '证据无法确认否认的全部范围' };
  }

  if (certificate.mode === 'denied') {
    return allListingInside
      ? { relation: 'contradicted', rule: '结论排除了全部声明值' }
      : { relation: 'inconclusive', rule: '否认证据不足以排除全部声明值' };
  }
  if (allCertificateInside) {
    return { relation: 'supported', rule: '结论义项包含在声明范围内' };
  }
  if (!anyCompatible && uniqueFeature.has(listing.feature)) {
    return { relation: 'contradicted', rule: '互斥义项' };
  }
  return { relation: 'inconclusive', rule: '相关义项不足以支持声明' };
}

function quantitative(listing: Claim, certificate: Claim): Proof {
  if (listing.unit !== certificate.unit || !listing.range || !certificate.range ||
    listing.mode === 'denied' || certificate.mode === 'denied') {
    return { relation: 'inconclusive', rule: '量值口径无法直接比较' };
  }
  if (contained(certificate.range, listing.range)) {
    return { relation: 'supported', rule: '结论区间完全落入声明' };
  }
  if (disjoint(certificate.range, listing.range)) {
    return { relation: 'contradicted', rule: '结论区间与声明不相交' };
  }
  return { relation: 'inconclusive', rule: '区间部分重合' };
}

function conflictingPair(a: Claim, b: Claim, dictionary: Lexicon): boolean {
  if (a.range && b.range && a.mode !== 'denied' && b.mode !== 'denied') {
    return disjoint(a.range, b.range);
  }
  if (a.mode === 'denied' && b.mode === 'denied') {
    return false;
  }
  return categorical(a, b, dictionary).relation === 'contradicted' &&
    categorical(b, a, dictionary).relation === 'contradicted';
}

function contradictory(source: Claim[], dictionary: Lexicon): string[] {
  const ids = new Set<string>();
  for (const [i, a] of source.entries()) {
    for (const b of source.slice(i + 1)) {
      // 不同层/区域的材质或处理可以共存于复合饰品，不算证书内部冲突。
      if (a.layer !== b.layer) {
        continue;
      }
      if (conflictingPair(a, b, dictionary)) {
        ids.add(a.id);
        ids.add(b.id);
      }
    }
  }
  return [...ids];
}

function compareQuantitySet(subject: Claim, candidates: Claim[]): Proof | undefined {
  if (!subject.range || subject.mode === 'denied') {
    return undefined;
  }
  const numerical = candidates.filter((claim) => claim.range &&
    claim.unit === subject.unit && claim.mode !== 'denied' && claim.layer === subject.layer);
  if (numerical.length < 2) {
    return undefined;
  }
  let combined = numerical[0].range!;
  for (const claim of numerical.slice(1)) {
    const intersected = joinRanges(combined, claim.range!);
    if (!intersected) {
      return { relation: 'inconclusive', rule: '证书量值限定相互冲突' };
    }
    combined = intersected;
  }
  return quantitative(subject, { ...numerical[0], range: combined });
}

function scopeLabel(claim: Claim, graph: LayerGraph): string {
  const partText = claim.scope?.text ?? (claim.part === 'item' ? '整件' : claim.part ?? '未确定部件');
  if (claim.blanket) {
    return `${partText}·全部处理（整体未经处理）`;
  }
  if (claim.layer) {
    const layerText = claim.layerSpan?.text ?? graph.label(claim.layer);
    const name = graph.label(claim.layer);
    const shown = layerText && layerText !== name ? `${name}（${layerText}）` : name;
    return `${partText}·${shown}`;
  }
  return `${partText}·整体`;
}

function buildLink(
  subject: Claim, evidence: Claim, dictionary: Lexicon, graph: LayerGraph,
  aligned: boolean
): ScopeLink {
  const coverage = classifyScope(subject.layer, evidence.layer, subject.mode);
  let proof: Proof;
  if (subject.range || evidence.range) {
    proof = quantitative(subject, evidence);
    if (coverage !== 'direct') {
      proof = {
        relation: 'inconclusive',
        rule: evidence.unit === subject.unit
          ? '层范围不同：带层名的计量值与整件计量值即使单位相同也不能互换'
          : proof.rule
      };
    }
  } else {
    proof = categorical(subject, evidence, dictionary);
  }
  return {
    claimId: evidence.id,
    coverage,
    finding: proof.relation,
    rule: proof.rule,
    certPart: evidence.part,
    certLayer: evidence.layer,
    certLabel: evidence.layerSpan?.text ?? graph.label(evidence.layer),
    certLayerName: graph.label(evidence.layer),
    aligned,
    crossPart: evidence.part !== subject.part
  };
}

function layerLocation(link: ScopeLink): string {
  if (!link.certLayer) {
    return link.certLabel || link.certLayerName;
  }
  return link.certLabel && link.certLabel !== link.certLayerName
    ? `${link.certLayerName}（${link.certLabel}）`
    : link.certLayerName;
}

function gatedVerdict(
  subject: Claim, scope: ScopeDescriptor, links: ScopeLink[], comparableIds: ReadonlySet<string>
): Comparison {
  const gated = links.filter((link) => !comparableIds.has(link.claimId));
  const base = { claimId: subject.id, part: subject.part, layer: subject.layer, feature: subject.feature, scope, links };
  const layerText = subject.layerSpan?.text ?? (subject.layer ? scope.label : '整体');
  if (subject.mode === 'denied' && subject.layer !== null &&
    gated.some((link) => link.coverage === 'separate')) {
    const locations = [...new Set(gated.map(layerLocation))].join('、');
    return {
      ...base, result: 'inconclusive', evidence: gated.map((link) => link.claimId),
      reason: `声明只否认${layerText}范围的处理；证书仅在${locations}检出，且未交代${layerText}，不能据此肯定或否定该条表层声明`
    };
  }
  if ((subject.feature === 'size' || subject.feature === 'mass') && subject.range) {
    const locations = [...new Set(gated.map(layerLocation))].join('、');
    return {
      ...base, result: 'inconclusive', evidence: gated.map((link) => link.claimId),
      reason: `计量值绑定的层范围与声明不同（证书尺寸位于${locations}）：带层名的厚度/尺寸和整件厚度即使采用相同单位也不能互换`
    };
  }
  const locations = [...new Set(gated.map(layerLocation))].join('、');
  return {
    ...base, result: 'inconclusive', evidence: gated.map((link) => link.claimId),
    reason: `证书陈述仅覆盖同一部件内的${locations}等层或具名区域，没有与声明相同范围的直接证据，只能作为部分覆盖或冲突线索`
  };
}

function assessBlanket(
  subject: Claim, allCertificate: Claim[], dictionary: Lexicon, graph: LayerGraph
): Comparison {
  const scope: ScopeDescriptor = {
    part: subject.part, layer: subject.layer, extent: subject.extent ?? 'complete',
    blanket: true, label: scopeLabel(subject, graph)
  };
  const reach = subject.part === 'item'
    ? allCertificate.filter((claim) => claim.feature === 'treatment')
    : allCertificate.filter((claim) => claim.feature === 'treatment' && claim.part === subject.part);
  const asserted = reach.filter((claim) => claim.mode === 'asserted' || claim.mode === 'alternatives');
  const denied = reach.filter((claim) => claim.mode === 'denied');
  const assertedIds = new Set(asserted.map((claim) => claim.id));
  const deniedIds = new Set(denied.map((claim) => claim.id));
  const links: ScopeLink[] = reach.map((claim) => {
    const link: ScopeLink = {
      ...buildLink(subject, claim, dictionary, graph, false),
      coverage: 'universal',
      crossPart: claim.part !== subject.part
    };
    if (assertedIds.has(claim.id)) {
      link.finding = 'contradicted';
      link.rule = '整体未经处理被证书明确列出的处理反证';
    } else if (deniedIds.has(claim.id)) {
      link.finding = 'supported';
      link.rule = '证书否认了该具体处理';
    }
    return link;
  });
  if (asserted.length > 0) {
    return {
      claimId: subject.id, part: subject.part, layer: subject.layer, feature: subject.feature,
      result: 'contradicted', evidence: asserted.map((claim) => claim.id),
      reason: '文案整体声称未经处理，报告明确列出的任意一处处理都是反证',
      scope, links
    };
  }
  if (denied.length > 0) {
    return {
      claimId: subject.id, part: subject.part, layer: subject.layer, feature: subject.feature,
      result: 'inconclusive', evidence: denied.map((claim) => claim.id),
      reason: '证书只否认了登记的具体处理，不能覆盖“整体未经处理”的全部范围',
      scope, links
    };
  }
  return {
    claimId: subject.id, part: subject.part, layer: subject.layer, feature: subject.feature,
    result: 'inconclusive', evidence: [], reason: '证书没有列明任何处理，无法核对整体未经处理声明',
    scope, links
  };
}

function assess(
  subject: Claim, candidates: Claim[], dictionary: Lexicon, graph: LayerGraph,
  allCertificate: Claim[], alignedIds: ReadonlySet<string>
): Comparison {
  const scope: ScopeDescriptor = {
    part: subject.part, layer: subject.layer, extent: subject.extent ?? 'complete',
    blanket: !!subject.blanket, label: scopeLabel(subject, graph)
  };
  const base = { claimId: subject.id, part: subject.part, layer: subject.layer, feature: subject.feature, scope };
  if (!active(subject)) {
    return { ...base, result: 'unasserted', reason: '原文为引用或不确定陈述', evidence: [], links: [] };
  }
  if (subject.part === null) {
    return { ...base, result: 'inconclusive', reason: '声明部件未能确定', evidence: [], links: [] };
  }
  if (subject.blanket && subject.feature === 'treatment' && subject.mode === 'denied') {
    return assessBlanket(subject, allCertificate, dictionary, graph);
  }

  const links = candidates.map((claim) =>
    buildLink(subject, claim, dictionary, graph, alignedIds.has(claim.id)));
  const accepted = candidates.filter(active);
  if (accepted.length === 0) {
    return {
      ...base, result: 'inconclusive', reason: '证书缺少同部件同属性确认证据',
      evidence: candidates.map((claim) => claim.id), links
    };
  }
  const inconsistent = contradictory(accepted, dictionary);
  if (inconsistent.length) {
    return { ...base, result: 'inconclusive', reason: '证书内部证据冲突', evidence: inconsistent, links };
  }
  // 同范围（direct）证据按既有规则直接裁定；整体否认对下层的明确处理可作反证
  // （universal + 肯定/选择模式）。其余跨层陈述只进入范围链接，不直接产生结论。
  const modeById = new Map(accepted.map((claim) => [claim.id, claim.mode]));
  const comparableIds = new Set(links
    .filter((link) => link.coverage === 'direct' ||
      (link.coverage === 'universal' && modeById.get(link.claimId) !== 'denied'))
    .map((link) => link.claimId));
  const comparableAccepted = accepted.filter((claim) => comparableIds.has(claim.id));
  const numericProof = compareQuantitySet(subject, comparableAccepted);
  if (numericProof) {
    return {
      ...base, result: numericProof.relation, reason: numericProof.rule,
      evidence: comparableAccepted.map((claim) => claim.id), links
    };
  }
  const comparisons = comparableAccepted.map((claim) => ({
    id: claim.id,
    proof: subject.range ? quantitative(subject, claim) : categorical(subject, claim, dictionary)
  }));
  if (comparisons.length === 0) {
    return gatedVerdict(subject, scope, links, comparableIds);
  }
  const supporting = comparisons.filter((item) => item.proof.relation === 'supported');
  const opposing = comparisons.filter((item) => item.proof.relation === 'contradicted');
  if (supporting.length && opposing.length) {
    return {
      ...base, result: 'inconclusive', reason: '支持和反证同时存在',
      evidence: [...supporting, ...opposing].map((item) => item.id), links
    };
  }
  const directional = supporting.length ? supporting : opposing;
  const relevant = directional.length ? directional : comparisons;
  const ruleText = [...new Set(relevant.map((item) => item.proof.rule))].join('；');
  const usedLinks = links.filter((link) => relevant.some((item) => item.id === link.claimId));
  const universalCounter = usedLinks.find((link) => link.coverage === 'universal');
  const reason = universalCounter && relevant[0].proof.relation === 'contradicted'
    ? `${ruleText}（声明范围：${scope.label}；反证位于${layerLocation(universalCounter)}）`
    : ruleText;
  return {
    ...base, result: relevant[0].proof.relation, reason,
    evidence: relevant.map((item) => item.id), links
  };
}

export function compare(listing: Extraction, certificate: Extraction, lexicon: Lexicon): Comparison[] {
  if (listing.kind !== 'listing' || certificate.kind !== 'certificate' ||
    listing.lexiconRevision !== lexicon.revision || certificate.lexiconRevision !== lexicon.revision) {
    throw new Error('只能比较使用同一词表版本的商品说明及鉴定结论');
  }
  const graph = new LayerGraph(lexicon.getEntries());

  // 同案对齐：证书只点名层/区域、没有点名部件时，若商品文案只涉及一个具体部件，
  // 把这些层陈述对齐到该部件；对齐关系在 links 中显式保留，不改动原始部件坐标。
  const concreteParts = [...new Set(listing.claims
    .map((claim) => claim.part)
    .filter((part): part is string => part !== null && part !== 'item'))];
  const alignedPart = new Map<string, string>();
  if (concreteParts.length === 1) {
    const target = concreteParts[0];
    for (const claim of certificate.claims) {
      if (claim.part === 'item' && claim.scope === undefined && claim.layer !== null) {
        alignedPart.set(claim.id, target);
      }
    }
  }
  const alignedIds = new Set(alignedPart.keys());

  const byScope = new Map<string, Claim[]>();
  for (const claim of certificate.claims) {
    const resolvedPart = alignedPart.get(claim.id) ?? claim.part;
    if (resolvedPart === null) {
      continue;
    }
    const key = resolvedPart + '/' + claim.feature;
    const list = byScope.get(key) ?? [];
    list.push(claim);
    byScope.set(key, list);
  }
  return listing.claims.map((claim) =>
    assess(claim, byScope.get(claim.part + '/' + claim.feature) ?? [],
      lexicon, graph, certificate.claims, alignedIds));
}
