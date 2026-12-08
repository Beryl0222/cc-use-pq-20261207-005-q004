import { Source } from '../text/source.js';
import { split } from '../text/segments.js';
import type { Segment } from '../text/segments.js';
import type { Lexicon, Term } from '../text/lexicon.js';
import type { Claim, DocumentKind, Extraction, Issue } from './model.js';
import { carriesPart, modeAt, partBefore } from './scope.js';
import type { BoundPart } from './scope.js';
import { readMeasures } from './measures.js';
import { LayerGraph, compositeScopeIssues, layerBefore, readBlanket, readExtent } from './layers.js';
import type { BoundLayer } from './layers.js';

interface PositionedClaim {
  claim: Omit<Claim, 'id'>;
  start: number;
  end: number;
}

const alternative = /^(?:或|或者|还是|\/)$/;
const label = /(?:材质|材料|成分|处理|颜色|色泽|产地|来源|重量|尺寸|直径|厚度)[:为是]/;

function lexicalCandidates(
  source: Source, segment: Segment, tokens: Term[], inherited: BoundPart,
  inheritedLayer: BoundLayer, issues: Issue[]
): PositionedClaim[] {
  const result: PositionedClaim[] = [];
  for (const term of tokens) {
    if (term.kind === 'part' || term.kind === 'layer') {
      continue;
    }
    const part = partBefore(source, segment, tokens, term.start, inherited, issues);
    const layer = layerBefore(source, tokens, term.start, inheritedLayer, issues);
    const cue = modeAt(source, segment, term.start);
    if (term.candidates.length > 1) {
      issues.push({
        rule: 'ambiguous-term', detail: '同一术语存在多个合法义项', span: source.span(term.start, term.end)
      });
    }
    const claim: PositionedClaim = {
      start: term.start, end: term.end,
      claim: {
        part: part.code,
        layer: layer.code,
        layerSpan: layer.span,
        extent: layer.code ? readExtent(source, layer.end ?? term.start, term.start) : 'complete',
        feature: term.kind,
        mode: cue.mode === 'asserted' && term.candidates.length > 1 ? 'alternatives' : cue.mode,
        values: term.candidates,
        span: source.span(term.start, term.end), clause: source.span(segment.start, segment.end),
        scope: part.span, cue: cue.span
      }
    };
    const previous = result.at(-1);
    if (previous && previous.claim.feature === term.kind && previous.claim.part === claim.claim.part &&
      previous.claim.layer === claim.claim.layer &&
      alternative.test(source.value.slice(previous.end, term.start))) {
      if (['asserted','alternatives'].includes(previous.claim.mode) &&
        ['asserted','alternatives'].includes(claim.claim.mode)) {
        previous.claim.mode = 'alternatives';
        previous.claim.values = [...new Set([...previous.claim.values, ...term.candidates])].sort();
        previous.claim.span = source.span(previous.start, term.end);
        previous.end = term.end;
        continue;
      }
      issues.push({
        rule: 'incompatible-alternatives', detail: '选择项使用了不同的陈述模式',
        span: source.span(previous.start, term.end)
      });
      previous.claim.mode = 'uncertain';
      claim.claim.mode = 'uncertain';
    }
    result.push(claim);
  }
  return result;
}

export function extract(kind: DocumentKind, input: string, lexicon: Lexicon): Extraction {
  const source = new Source(input);
  const graph = new LayerGraph(lexicon.getEntries());
  const { segments, unclosed } = split(source.value);
  const issues: Issue[] = unclosed.map((index) => ({
    rule: 'unclosed-quote', span: source.span(index, index + 1), detail: '段落中存在未闭合引用'
  }));
  const claims: Claim[] = [];
  const layerMentions: Extraction['layerMentions'] = [];
  let inherited: BoundPart = { code: 'item' };
  let inheritedLayer: BoundLayer = { code: null };
  for (const segment of segments) {
    const tokens = lexicon.scan(source.value, segment.start, segment.end);
    issues.push(...compositeScopeIssues(source, segment, tokens));
    for (const term of tokens) {
      if (term.kind !== 'layer' || term.candidates.length !== 1) {
        continue;
      }
      const node = graph.node(term.code);
      layerMentions.push({
        code: term.code,
        role: node?.role ?? 'region',
        span: source.span(term.start, term.end),
        extent: readExtent(source, term.end, Math.min(term.end + 6, segment.end))
      });
    }
    const lexical = lexicalCandidates(source, segment, tokens, inherited, inheritedLayer, issues);
    const quantities: PositionedClaim[] = readMeasures(source, segment, issues).map((value) => {
      const part = partBefore(source, segment, tokens, value.start, inherited, issues);
      const layer = layerBefore(source, tokens, value.start, inheritedLayer, issues);
      const cue = modeAt(source, segment, value.start);
      return {
        start: value.start, end: value.end,
        claim: {
          part: part.code, layer: layer.code, layerSpan: layer.span,
          extent: layer.code ? readExtent(source, layer.end ?? value.start, value.start) : 'complete',
          feature: value.feature, values: [], mode: cue.mode, unit: value.unit,
          range: value.range, span: source.span(value.start, value.end),
          clause: source.span(segment.start, segment.end), scope: part.span, cue: cue.span
        }
      };
    });
    const blankets: PositionedClaim[] = readBlanket(source, segment, tokens).map((mention) => {
      const part = partBefore(source, segment, tokens, mention.objectStart, inherited, issues);
      const layer = layerBefore(source, tokens, mention.objectStart, inheritedLayer, issues);
      const cue = modeAt(source, segment, mention.objectStart);
      return {
        start: mention.objectStart, end: mention.objectEnd,
        claim: {
          part: part.code, layer: layer.code, layerSpan: layer.span,
          extent: layer.code ? readExtent(source, layer.end ?? mention.objectStart, mention.objectStart) : 'complete',
          blanket: true, feature: 'treatment', values: [],
          mode: cue.mode === 'asserted' ? 'denied' : cue.mode,
          span: source.span(mention.objectStart, mention.objectEnd),
          clause: source.span(segment.start, segment.end), scope: part.span, cue: cue.span
        }
      };
    });
    const current = [...lexical, ...quantities, ...blankets]
      .sort((a, b) => a.start - b.start || a.end - b.end);
    for (const entry of current) {
      claims.push({ id: 'c' + (claims.length + 1), ...entry.claim });
    }
    if (current.length === 0 && label.test(source.value.slice(segment.start, segment.end))) {
      issues.push({
        rule: 'unsupported-reading', detail: '带属性标签的文字没有已支持的读取结果',
        span: source.span(segment.start, segment.end)
      });
    }
    if (carriesPart(segment)) {
      const explicit = tokens.filter((term) => term.kind === 'part' && term.candidates.length === 1).at(-1);
      if (explicit) {
        inherited = { code: explicit.code, span: source.span(explicit.start, explicit.end) };
      }
      const explicitLayer = tokens.filter((term) => term.kind === 'layer' && term.candidates.length === 1).at(-1);
      if (explicitLayer) {
        inheritedLayer = {
          code: explicitLayer.code, span: source.span(explicitLayer.start, explicitLayer.end),
          start: explicitLayer.start, end: explicitLayer.end
        };
      }
    } else {
      inherited = { code: 'item' };
      inheritedLayer = { code: null };
    }
  }
  if (!claims.length) {
    issues.push({ rule: 'empty-extraction', detail: '没有可比较的具体属性声明' });
  }
  return {
    kind, lexiconRevision: lexicon.revision, claims, issues,
    layerMentions,
    layerRelations: graph.relations.map((relation) => ({ ...relation }))
  };
}
