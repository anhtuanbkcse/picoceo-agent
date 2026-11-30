import 'dart:async';

import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';

import '../agent/turns.dart';
import '../ai/prompts.dart';
import '../app_state.dart';
import '../protocol/models.dart';
import 'agent_face.dart';
import 'voice.dart';
import 'widgets.dart';

/// Reception kiosk: greets visitors, answers from knowledge, captures leads
/// and visits, hands off to the team and speaks the team's reply.
class ReceptionScreen extends StatefulWidget {
  const ReceptionScreen({super.key});

  @override
  State<ReceptionScreen> createState() => _ReceptionScreenState();
}

class _ReceptionScreenState extends State<ReceptionScreen> {
  final _voice = Voice();
  final _scroll = ScrollController();
  final List<ChatMessage> _messages = [];
  final List<ChatTurn> _history = [];
  String _session = const Uuid().v4();
  bool _busy = false;
  StreamSubscription<InboxItem>? _sub;
  Timer? _idle;
  AppState? _app;
  String? _configId;

  // Voice mode: the company-chosen face on top, captions below, and the agent
  // listens again by itself after it speaks (once a visitor has started).
  static const _kVoiceMode = 'settings.voiceMode';
  bool _voiceMode = true;
  bool _active = false;

  FaceState get _faceState => _voice.listening
      ? FaceState.listening
      : _busy
          ? FaceState.thinking
          : _voice.speaking
              ? FaceState.speaking
              : FaceState.idle;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final app = AppScope.of(context);
    if (!identical(app, _app)) {
      _app = app;
      _sub?.cancel();
      _sub = app.replies.listen(_onReply);
      _voiceMode = app.store.getString(_kVoiceMode) != '0';
    }
    if (_configId != app.config.id) {
      _configId = app.config.id;
      unawaited(_voice.init(app.config.language));
      _newVisitor(speak: false, rebuild: false);
    }
  }

  @override
  void initState() {
    super.initState();
    _voice.addListener(() => mounted ? setState(() {}) : null);
  }

  @override
  void dispose() {
    _sub?.cancel();
    _idle?.cancel();
    _voice.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _newVisitor({bool speak = true, bool rebuild = true}) {
    final app = _app!;
    if (app.openHandoffs.contains(_session)) app.closeHandoff(_session);
    _session = const Uuid().v4();
    _history.clear();
    _messages
      ..clear()
      ..add(ChatMessage('agent', app.config.greeting.isEmpty ? 'Hello! How can I help you?' : app.config.greeting));
    _history.add(ChatTurn('agent', _messages.first.text));
    if (speak) unawaited(_say(_messages.first.text));
    if (rebuild && mounted) setState(() {});
  }

  /// Speaks, then (voice mode, conversation started) listens for the answer.
  Future<void> _say(String text) async {
    await _voice.speak(text);
    if (mounted && _voiceMode && _active && !_busy && !_voice.listening && !_voice.muted) {
      await _voice.listen(_send);
    }
  }

  /// The face is the big talk button: interrupt, listen, or stop listening.
  Future<void> _faceTap() async {
    _active = true;
    _touch();
    if (_voice.speaking) await _voice.stopSpeaking();
    if (_voice.listening) {
      await _voice.stopListening();
    } else if (!_busy) {
      await _voice.listen(_send);
    }
  }

  Future<void> _setVoiceMode(bool v) async {
    setState(() => _voiceMode = v);
    await _app!.store.setString(_kVoiceMode, v ? '1' : '0');
  }

  void _touch() {
    _idle?.cancel();
    _idle = Timer(const Duration(minutes: 3), () {
      if (mounted && !_busy) _newVisitor(speak: false);
    });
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
    unawaited(_say(it.text));
    _touch();
  }

  Future<void> _send(String text) async {
    final app = _app!;
    _touch();
    _add(ChatMessage('customer', text));
    setState(() => _busy = true);
    final out = await runReceptionTurn(app.ai, app.config, _history, text, app.inferenceMode);
    _history.add(ChatTurn('customer', text));
    if (!mounted) return;
    setState(() => _busy = false);
    final t = out.turn;
    _add(ChatMessage('agent', t.reply, out.meta));
    _history.add(ChatTurn('agent', t.reply));
    unawaited(_say(t.reply));

    final src = out.meta.error == null ? out.meta.source : null;
    switch (t.intent) {
      case 'lead':
        final l = t.lead!;
        await app.report(
          kind: 'lead',
          session: _session,
          text: 'New lead: ${l['name']} (${l['contact']}) — ${l['need']}',
          data: l,
          source: src,
        );
        _add(ChatMessage('system', 'Lead sent to ${app.config.reportsTo.isEmpty ? 'the team' : app.config.reportsTo}.'));
      case 'visit':
        final v = t.visit!;
        await app.report(
          kind: 'visit',
          session: _session,
          text: 'Visitor ${v['visitor']} is here to see ${v['host'].toString().isEmpty ? 'the team' : v['host']}: ${v['purpose']}',
          data: v,
          source: src,
        );
        _add(ChatMessage('system', 'The team has been notified of the visit.'));
      case 'handoff':
        await app.report(
          kind: 'handoff',
          session: _session,
          text: 'A visitor asked: $text',
          data: {'question': text},
          source: src,
        );
        _add(ChatMessage('system', 'Asked the team — waiting for their reply…'));
    }
  }

  Future<void> _mic() async {
    _active = true;
    if (_voice.listening) {
      await _voice.stopListening();
    } else {
      await _voice.listen(_send);
    }
  }

  void _announce(String text) {
    _add(ChatMessage('agent', text));
    unawaited(_say(text));
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final cs = Theme.of(context).colorScheme;
    final waiting = app.openHandoffs.contains(_session);
    final chat = Column(children: [
      TaskBanners(onAct: _announce),
      Expanded(
        child: ListView.builder(
          controller: _scroll,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          itemCount: _messages.length + (_busy ? 1 : 0),
          itemBuilder: (_, i) => i < _messages.length
              ? ChatBubble(_messages[i], fontSize: 22)
              : const Padding(
                  padding: EdgeInsets.all(12),
                  child: Align(alignment: Alignment.centerLeft, child: _Typing()),
                ),
        ),
      ),
      if (waiting)
        Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 8),
            Text('Waiting for the team…', style: TextStyle(color: cs.primary)),
          ]),
        ),
      if (_voice.error != null && !_voice.listening)
        Text(_voice.error!, style: TextStyle(color: cs.error)),
      ChatInput(
        onSend: _send,
        onMic: _mic,
        listening: _voice.listening,
        partial: _voice.partial,
        busy: _busy,
        hint: 'Type your question…',
      ),
    ]);

    final modeToggle = Padding(
      padding: const EdgeInsets.fromLTRB(8, 4, 8, 0),
      child: Row(children: [
        TextButton.icon(
          onPressed: () => _newVisitor(),
          icon: const Icon(Icons.person_add_alt, size: 18),
          label: const Text('New visitor'),
        ),
        const Spacer(),
        TextButton.icon(
          key: const Key('voice-mode-toggle'),
          onPressed: () => _setVoiceMode(!_voiceMode),
          icon: Icon(_voiceMode ? Icons.chat_bubble_outline : Icons.record_voice_over, size: 18),
          label: Text(_voiceMode ? 'Chat mode' : 'Voice mode'),
        ),
      ]),
    );

    if (_voiceMode) {
      // Face on top, the conversation as captions underneath.
      final state = _faceState;
      return Column(children: [
        modeToggle,
        Expanded(
          flex: 11,
          child: Column(children: [
            Expanded(
              child: Center(
                child: GestureDetector(
                  key: const Key('agent-face'),
                  onTap: _faceTap,
                  child: Padding(
                    padding: const EdgeInsets.all(8),
                    child: AgentFaceView(face: app.config.face, state: state, mouth: _voice.mouth, name: app.config.name),
                  ),
                ),
              ),
            ),
            Text(faceStateLabel(state, app.config.name),
                style: Theme.of(context).textTheme.titleMedium?.copyWith(color: cs.onSurfaceVariant)),
            if (_voice.listening && _voice.partial.isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 4),
                child: Text(_voice.partial,
                    textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontStyle: FontStyle.italic, color: cs.onSurfaceVariant)),
              ),
          ]),
        ),
        Expanded(flex: 9, child: Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 900), child: chat))),
      ]);
    }

    return LayoutBuilder(builder: (context, c) {
      final wide = c.maxWidth >= 900;
      if (!wide) return Column(children: [modeToggle, Expanded(child: chat)]);
      return Row(children: [
        SizedBox(
          width: 340,
          child: ListView(padding: const EdgeInsets.all(16), children: [
            CircleAvatar(
              radius: 56,
              backgroundColor: cs.primaryContainer,
              child: Text(app.config.name.isEmpty ? '?' : app.config.name[0].toUpperCase(),
                  style: TextStyle(fontSize: 52, color: cs.onPrimaryContainer)),
            ),
            const SizedBox(height: 12),
            Text(app.config.name, textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineMedium),
            Text(app.config.companyName, textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 16),
            FilledButton.tonalIcon(
              onPressed: () => _newVisitor(),
              icon: const Icon(Icons.person_add_alt),
              label: const Text('New visitor'),
            ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: _voice.toggleMute,
              icon: Icon(_voice.muted ? Icons.volume_off : Icons.volume_up),
              label: Text(_voice.muted ? 'Voice off' : 'Voice on'),
            ),
            const SizedBox(height: 16),
            const ModelStatusCard(compact: true),
          ]),
        ),
        const VerticalDivider(width: 1),
        Expanded(child: Column(children: [modeToggle, Expanded(child: chat)])),
      ]);
    });
  }
}

class _Typing extends StatelessWidget {
  const _Typing();
  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: 10),
        Text('Thinking…', style: Theme.of(context).textTheme.bodyLarge),
      ]);
}
