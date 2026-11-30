import 'dart:convert';

import '../protocol/models.dart';

/// Conversation turn kept on the device; folded into each single-turn prompt.
class ChatTurn {
  final String role; // "customer" | "agent" | "company"
  final String text;
  const ChatTurn(this.role, this.text);
}

class PromptParts {
  final String system;
  final String prompt;
  final String schema; // JSON schema string
  const PromptParts(this.system, this.prompt, this.schema);

  int get estimatedTokens => estimateTokens(system) + estimateTokens(prompt);
}

/// Total budget for one request (PROTOCOL: keep under ~3500 tokens; the
/// on-device model caps input+output at 4000).
const int kPromptTokenBudget = 3500;
const int kKnowledgeTokenCap = 1500;
const int kMaxHistoryTurns = 12;

/// Rough, conservative token estimate (≈ 4 chars per token for English,
/// counted higher for non-ASCII text).
int estimateTokens(String s) {
  var ascii = 0, other = 0;
  for (final c in s.runes) {
    if (c < 128) {
      ascii++;
    } else {
      other++;
    }
  }
  return (ascii / 4).ceil() + (other / 2).ceil();
}

/// Truncates [s] so that it fits in [maxTokens], cutting on a line or word
/// boundary when possible and adding an ellipsis marker.
String truncateToTokens(String s, int maxTokens) {
  if (maxTokens <= 0) return '';
  if (estimateTokens(s) <= maxTokens) return s;
  var lo = 0, hi = s.length;
  while (lo < hi) {
    final mid = (lo + hi + 1) ~/ 2;
    if (estimateTokens(s.substring(0, mid)) <= maxTokens - 2) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  var cut = s.substring(0, lo);
  final nl = cut.lastIndexOf('\n');
  final sp = cut.lastIndexOf(' ');
  if (nl > cut.length * 0.7) {
    cut = cut.substring(0, nl);
  } else if (sp > cut.length * 0.8) {
    cut = cut.substring(0, sp);
  }
  return '${cut.trimRight()} …';
}

const receptionSchema = '''
{"type":"object","properties":{
 "reply":{"type":"string"},
 "intent":{"type":"string","enum":["answer","smalltalk","lead","visit","handoff"]},
 "lead":{"type":"object","properties":{"name":{"type":"string"},"contact":{"type":"string"},"need":{"type":"string"}},"required":["name","contact","need"]},
 "visit":{"type":"object","properties":{"visitor":{"type":"string"},"host":{"type":"string"},"purpose":{"type":"string"}},"required":["visitor","host","purpose"]}
},"required":["reply","intent"]}''';

const ordersSchema = '''
{"type":"object","properties":{
 "reply":{"type":"string"},
 "intent":{"type":"string","enum":["ordering","question","confirm","handoff"]},
 "cart":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"qty":{"type":"integer"},"notes":{"type":"string"}},"required":["name","qty","notes"]}},
 "table":{"type":"string"}
},"required":["reply","intent","cart","table"]}''';

String _langName(String bcp47) {
  final l = bcp47.toLowerCase();
  if (l.startsWith('vi')) return 'Vietnamese';
  if (l.startsWith('ko')) return 'Korean';
  if (l.startsWith('ja')) return 'Japanese';
  if (l.startsWith('fr')) return 'French';
  if (l.startsWith('es')) return 'Spanish';
  if (l.startsWith('de')) return 'German';
  return 'English';
}

String _systemFor(AgentConfig c, String role, String rules, String format) => '''
You are ${c.name}, the $role of ${c.companyName.isEmpty ? 'the company' : c.companyName}. You report to the ${c.reportsTo.isEmpty ? 'team' : c.reportsTo}.
Persona: ${c.persona.isEmpty ? 'friendly and concise' : c.persona}
Reply in ${_langName(c.language)}. Keep "reply" short (1–3 sentences) because it is spoken aloud.
Rules:
- Answer ONLY from the KNOWLEDGE${c.menu.isNotEmpty ? ' and MENU' : ''} below. Never invent facts, prices, names or policies.
- If you are not sure, use intent "handoff" and reply politely, e.g. "Let me check with the team."
$rules
Respond with ONE JSON object only, no markdown, matching:
$format''';

String _history(List<ChatTurn> turns, int budget) {
  final out = <String>[];
  var used = 0;
  for (final t in turns.reversed.take(kMaxHistoryTurns)) {
    final who = switch (t.role) {
      'agent' => 'You',
      'company' => 'Company',
      _ => 'Customer',
    };
    final line = '$who: ${t.text.replaceAll('\n', ' ')}';
    final cost = estimateTokens(line) + 1;
    if (used + cost > budget) break;
    used += cost;
    out.add(line);
  }
  return out.reversed.join('\n');
}

PromptParts _assemble(String system, String knowledgeBlock, List<ChatTurn> history, String tail, String schema) {
  final fixed = estimateTokens(system) + estimateTokens(tail) + 400; // reserve for the JSON answer
  final knowledgeBudget = (kPromptTokenBudget - fixed).clamp(200, kKnowledgeTokenCap);
  final knowledge = truncateToTokens(knowledgeBlock, knowledgeBudget);
  final historyBudget = kPromptTokenBudget - fixed - estimateTokens(knowledge);
  final hist = historyBudget > 30 ? _history(history, historyBudget) : '';
  final prompt = StringBuffer()
    ..writeln(knowledge)
    ..writeln()
    ..writeln('CONVERSATION SO FAR:')
    ..writeln(hist.isEmpty ? '(none)' : hist)
    ..writeln()
    ..write(tail);
  return PromptParts(system, prompt.toString(), schema);
}

/// Reception: one turn with a visitor.
PromptParts buildReceptionPrompt(AgentConfig c, List<ChatTurn> history, String customerText) {
  final system = _systemFor(
    c,
    'receptionist',
    '''- If the visitor wants something from the company (a quote, a booking, a callback), collect name, contact and need; when you have all three use intent "lead" with "lead" filled.
- If the visitor is here to see someone, collect their name, who they are visiting and why; when you have them use intent "visit" with "visit" filled.
- Greetings and chit-chat: intent "smalltalk". Questions answered from KNOWLEDGE: intent "answer".''',
    '{"reply": string, "intent": "answer"|"smalltalk"|"lead"|"visit"|"handoff", "lead"?: {"name","contact","need"}, "visit"?: {"visitor","host","purpose"}}',
  );
  final knowledge = 'KNOWLEDGE:\n${c.knowledge.trim().isEmpty ? '(none)' : c.knowledge.trim()}';
  final tail = 'Customer: ${truncateToTokens(customerText.trim(), 300)}\nJSON:';
  return _assemble(system, knowledge, history, tail, receptionSchema);
}

String menuBlock(List<MenuItem> menu) => menu
    .map((m) => '- ${m.name} — ${m.price}${(m.desc ?? '').isEmpty ? '' : ' (${m.desc})'}')
    .join('\n');

/// Orders: one turn with a diner/caller; [cart] is the full current cart.
PromptParts buildOrdersPrompt(
  AgentConfig c,
  List<ChatTurn> history,
  String customerText, {
  required List<Map<String, dynamic>> cart,
  String table = '',
}) {
  final system = _systemFor(
    c,
    'order taker',
    '''- "cart" is ALWAYS the FULL updated cart after this turn. Item names MUST be copied exactly from the MENU. If something is not on the menu, say so and do not add it.
- Use intent "ordering" while the customer adds/changes items, "question" for questions, "confirm" only when the customer clearly says the order is complete.
- Put the table number (or "takeaway") in "table" if mentioned, otherwise keep the previous value or "".
- Never state a price that is not on the MENU.''',
    '{"reply": string, "intent": "ordering"|"question"|"confirm"|"handoff", "cart": [{"name": string, "qty": integer, "notes": string}], "table": string}',
  );
  // The menu is the most important grounding: it is never truncated before knowledge.
  final knowledge = 'MENU:\n${menuBlock(c.menu)}\n\nKNOWLEDGE:\n${c.knowledge.trim().isEmpty ? '(none)' : c.knowledge.trim()}';
  final tail = 'CURRENT CART: ${jsonEncode(cart)}\nTABLE: ${table.isEmpty ? '""' : table}\n'
      'Customer: ${truncateToTokens(customerText.trim(), 300)}\nJSON:';
  return _assemble(system, knowledge, history, tail, ordersSchema);
}
