import 'dart:async';

import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';

import '../agent/turns.dart';
import '../ai/json_repair.dart';
import '../ai/prompts.dart';
import '../app_state.dart';
import '../orders/cart.dart';
import '../protocol/models.dart';
import 'voice.dart';
import 'widgets.dart';

/// Menu-grounded ordering chat with a live cart.
class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key});

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  final _voice = Voice();
  final _scroll = ScrollController();
  final List<ChatMessage> _messages = [];
  final List<ChatTurn> _history = [];
  List<CartLine> _cart = [];
  String _table = '';
  String _session = const Uuid().v4();
  bool _busy = false;
  bool _readyToConfirm = false;
  StreamSubscription<InboxItem>? _sub;
  AppState? _app;
  String? _configId;

  @override
  void initState() {
    super.initState();
    _voice.addListener(() => mounted ? setState(() {}) : null);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final app = AppScope.of(context);
    if (!identical(app, _app)) {
      _app = app;
      _sub?.cancel();
      _sub = app.replies.listen(_onReply);
    }
    if (_configId != app.config.id) {
      _configId = app.config.id;
      unawaited(_voice.init(app.config.language));
      _reset(rebuild: false);
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    _voice.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _reset({bool rebuild = true}) {
    final app = _app!;
    if (app.openHandoffs.contains(_session)) app.closeHandoff(_session);
    _session = const Uuid().v4();
    _cart = [];
    _table = '';
    _readyToConfirm = false;
    _history.clear();
    final greet = app.config.greeting.isEmpty ? 'Hello! What would you like to order?' : app.config.greeting;
    _messages
      ..clear()
      ..add(ChatMessage('agent', greet));
    _history.add(ChatTurn('agent', greet));
    if (rebuild && mounted) setState(() {});
  }

  void _add(ChatMessage m) {
    setState(() => _messages.add(m));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo(_scroll.position.maxScrollExtent + 200,
            duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      }
    });
  }

  void _onReply(InboxItem it) {
    if (it.session != _session || !mounted) return;
    _add(ChatMessage('company', it.text));
    _history.add(ChatTurn('company', it.text));
    unawaited(_voice.speak(it.text));
  }

  Future<void> _send(String text) async {
    final app = _app!;
    _add(ChatMessage('customer', text));
    setState(() => _busy = true);
    final out = await runOrdersTurn(app.ai, app.config, _history, text, app.inferenceMode, cart: _cart, table: _table);
    _history.add(ChatTurn('customer', text));
    if (!mounted) return;
    final t = out.turn;
    setState(() {
      _busy = false;
      _cart = out.cart.lines;
      if (t.table.isNotEmpty) _table = t.table;
      _readyToConfirm = t.intent == 'confirm' && _cart.isNotEmpty;
    });
    _add(ChatMessage('agent', t.reply, out.meta));
    _history.add(ChatTurn('agent', t.reply));
    unawaited(_voice.speak(t.reply));
    if (out.cart.rejected.isNotEmpty) {
      _add(ChatMessage('system', 'Not on the menu, not added: ${out.cart.rejected.join(', ')}'));
    }
    if (t.intent == 'handoff') {
      await app.report(
        kind: 'handoff',
        session: _session,
        text: 'A customer asked: $text',
        data: {'question': text},
        source: out.meta.error == null ? out.meta.source : null,
      );
      _add(ChatMessage('system', 'Asked the team — waiting for their reply…'));
    }
  }

  Future<void> _confirm() async {
    final app = _app!;
    if (_cart.isEmpty) return;
    final total = cartTotal(_cart, app.config.menu);
    final data = <String, dynamic>{
      'items': _cart.map((l) => {'name': l.name, 'qty': l.qty, if (l.notes.isNotEmpty) 'notes': l.notes}).toList(),
      if (total != null) 'total': total,
      if (_table.isNotEmpty) 'table': _table,
    };
    await app.report(
      kind: 'order',
      session: _session,
      text: 'Order${_table.isEmpty ? '' : ' for table $_table'}: ${cartSummary(_cart)}${total == null ? '' : ' — total $total'}',
      data: data,
    );
    if (!mounted) return;
    final msg = app.demoMode ? 'Sent to the kitchen (demo — not really sent).' : 'Sent to the kitchen!';
    _add(ChatMessage('system', msg));
    unawaited(_voice.speak('Thank you! Your order has been sent to the kitchen.'));
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    await Future<void>.delayed(const Duration(seconds: 2));
    if (mounted) _reset();
  }

  void _changeQty(int i, int delta) {
    setState(() {
      final l = _cart[i];
      final q = l.qty + delta;
      if (q <= 0) {
        _cart.removeAt(i);
      } else {
        _cart[i] = CartLine(l.name, q.clamp(1, kMaxQtyPerLine), l.notes);
      }
      _readyToConfirm = false;
    });
  }

  void _addFromMenu(MenuItem m) {
    final v = validateCart([..._cart, CartLine(m.name, 1)], _app!.config.menu);
    setState(() => _cart = v.lines);
  }

  Future<void> _mic() async {
    if (_voice.listening) {
      await _voice.stopListening();
    } else {
      await _voice.listen(_send);
    }
  }

  Widget _cartPanel(BuildContext context, {bool scrollable = true}) {
    final app = AppScope.of(context);
    final cs = Theme.of(context).colorScheme;
    final total = cartTotal(_cart, app.config.menu);
    final lines = [
      for (var i = 0; i < _cart.length; i++)
        ListTile(
          dense: false,
          title: Text(_cart[i].name, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
          subtitle: _cart[i].notes.isEmpty ? null : Text(_cart[i].notes),
          trailing: Row(mainAxisSize: MainAxisSize.min, children: [
            IconButton(onPressed: () => _changeQty(i, -1), icon: const Icon(Icons.remove_circle_outline)),
            Text('${_cart[i].qty}', style: const TextStyle(fontSize: 20)),
            IconButton(onPressed: () => _changeQty(i, 1), icon: const Icon(Icons.add_circle_outline)),
          ]),
        ),
    ];
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
        child: Row(children: [
          Icon(Icons.shopping_bag_outlined, color: cs.primary),
          const SizedBox(width: 8),
          Expanded(
            child: Text('Your order', overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.titleLarge),
          ),
          if (_table.isNotEmpty) Chip(label: Text(_table == 'takeaway' ? 'Takeaway' : 'Table $_table')),
        ]),
      ),
      if (_cart.isEmpty)
        const Padding(padding: EdgeInsets.all(16), child: Text('Nothing yet — tell me what you would like.'))
      else if (scrollable)
        Flexible(child: ListView(shrinkWrap: true, children: lines))
      else
        ...lines,
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
        child: Row(children: [
          Expanded(
            child: total == null
                ? const SizedBox.shrink()
                : Text('Total: $total', overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.titleMedium),
          ),
          const SizedBox(width: 8),
          FilledButton.icon(
            style: FilledButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
              backgroundColor: _readyToConfirm ? Colors.green : null,
            ),
            onPressed: _cart.isEmpty || _busy ? null : _confirm,
            icon: const Icon(Icons.check),
            label: const Text('Confirm', style: TextStyle(fontSize: 18)),
          ),
        ]),
      ),
    ]);
  }

  Widget _menuChips(BuildContext context) {
    final menu = AppScope.of(context).config.menu;
    return SizedBox(
      height: 52,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        children: [
          for (final m in menu)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: ActionChip(
                avatar: const Icon(Icons.add, size: 18),
                label: Text('${m.name} · ${m.price}'),
                onPressed: () => _addFromMenu(m),
              ),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final cs = Theme.of(context).colorScheme;
    if (app.config.menu.isEmpty) {
      return const Center(child: Text('This agent has no menu yet. Add one in the PicoCEO console.'));
    }
    final chat = Column(children: [
      const TaskBanners(),
      _menuChips(context),
      Expanded(
        child: ListView.builder(
          controller: _scroll,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          itemCount: _messages.length + (_busy ? 1 : 0),
          itemBuilder: (_, i) => i < _messages.length
              ? ChatBubble(_messages[i])
              : const Padding(
                  padding: EdgeInsets.all(12),
                  child: Align(alignment: Alignment.centerLeft, child: LinearProgressIndicator()),
                ),
        ),
      ),
      if (_voice.error != null && !_voice.listening) Text(_voice.error!, style: TextStyle(color: cs.error)),
      ChatInput(
        onSend: _send,
        onMic: _mic,
        listening: _voice.listening,
        partial: _voice.partial,
        busy: _busy,
        hint: 'e.g. "Two Pho Bo, table 5"',
      ),
    ]);

    return LayoutBuilder(builder: (context, c) {
      if (c.maxWidth >= 840) {
        return Row(children: [
          Expanded(child: chat),
          const VerticalDivider(width: 1),
          SizedBox(width: 380, child: SingleChildScrollView(child: _cartPanel(context, scrollable: false))),
        ]);
      }
      return Column(children: [
        Expanded(child: chat),
        Material(
          elevation: 6,
          color: cs.surfaceContainer,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: c.maxHeight * 0.4),
            child: _cartPanel(context),
          ),
        ),
      ]);
    });
  }
}
