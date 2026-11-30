import '../ai/hybrid_ai.dart';
import '../ai/json_repair.dart';
import '../ai/prompts.dart';
import '../orders/cart.dart';
import '../protocol/models.dart';

/// Reply metadata shown as the badge under every agent message.
class ReplyMeta {
  final InferenceSource source;
  final int ms;
  final String? error;
  const ReplyMeta(this.source, this.ms, {this.error});
}

class ReceptionOutcome {
  final ReceptionTurn turn;
  final ReplyMeta meta;
  const ReceptionOutcome(this.turn, this.meta);
}

class OrdersOutcome {
  final OrdersTurn turn;
  final CartValidation cart;
  final ReplyMeta meta;
  const OrdersOutcome(this.turn, this.cart, this.meta);
}

Future<ReceptionOutcome> runReceptionTurn(
  HybridAi ai,
  AgentConfig cfg,
  List<ChatTurn> history,
  String text,
  InferenceMode mode,
) async {
  final p = buildReceptionPrompt(cfg, history, text);
  try {
    final r = await ai.generate(system: p.system, prompt: p.prompt, schema: p.schema, mode: mode);
    final turn = ReceptionTurn.fromModel(parseModelJson(r.text), r.text);
    return ReceptionOutcome(turn, ReplyMeta(r.source, r.ms));
  } on AiException catch (e) {
    return ReceptionOutcome(
      const ReceptionTurn(reply: 'Sorry, I\'m having trouble thinking right now. Let me get someone from the team.', intent: 'handoff'),
      ReplyMeta(InferenceSource.mock, 0, error: e.readable),
    );
  }
}

Future<OrdersOutcome> runOrdersTurn(
  HybridAi ai,
  AgentConfig cfg,
  List<ChatTurn> history,
  String text,
  InferenceMode mode, {
  required List<CartLine> cart,
  required String table,
}) async {
  final p = buildOrdersPrompt(cfg, history, text, cart: cart.map((c) => c.toJson()).toList(), table: table);
  try {
    final r = await ai.generate(system: p.system, prompt: p.prompt, schema: p.schema, mode: mode);
    final turn = OrdersTurn.fromModel(parseModelJson(r.text), r.text);
    // If the model omitted the cart, keep the current one.
    final proposed = turn.cartPresent ? turn.cart : cart;
    return OrdersOutcome(turn, validateCart(proposed, cfg.menu), ReplyMeta(r.source, r.ms));
  } on AiException catch (e) {
    return OrdersOutcome(
      OrdersTurn(reply: 'Sorry, I didn\'t catch that. Could you try again?', intent: 'question', cart: cart, table: table),
      CartValidation(cart, const []),
      ReplyMeta(InferenceSource.mock, 0, error: e.readable),
    );
  }
}
