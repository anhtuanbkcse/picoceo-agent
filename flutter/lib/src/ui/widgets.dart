import 'package:flutter/material.dart';

import '../agent/turns.dart';
import '../ai/hybrid_ai.dart';
import '../app_state.dart';

/// Gives the widget tree access to [AppState] and rebuilds on change.
class AppScope extends InheritedNotifier<AppState> {
  const AppScope({super.key, required AppState state, required super.child}) : super(notifier: state);

  static AppState of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<AppScope>()!.notifier!;
  static AppState read(BuildContext context) => context.getInheritedWidgetOfExactType<AppScope>()!.notifier!;
}

/// "On-device · 412 ms" / "Cloud · 980 ms" / "Mock" badge under agent replies.
class SourceBadge extends StatelessWidget {
  final ReplyMeta meta;
  const SourceBadge(this.meta, {super.key});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final (icon, bg, fg) = switch (meta.source) {
      InferenceSource.onDevice => (Icons.phone_android, cs.tertiaryContainer, cs.onTertiaryContainer),
      InferenceSource.inCloud => (Icons.cloud_outlined, cs.secondaryContainer, cs.onSecondaryContainer),
      InferenceSource.mock => (Icons.science_outlined, cs.surfaceContainerHighest, cs.onSurfaceVariant),
    };
    final label = meta.error != null ? 'Error' : '${meta.source.label} · ${meta.ms} ms';
    return Tooltip(
      message: meta.error ?? 'Answered ${meta.source == InferenceSource.onDevice ? 'on this device (Gemini Nano)' : meta.source == InferenceSource.inCloud ? 'by Gemini in the cloud' : 'by the offline mock'}',
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(
          color: meta.error != null ? cs.errorContainer : bg,
          borderRadius: BorderRadius.circular(20),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(meta.error != null ? Icons.error_outline : icon, size: 14, color: meta.error != null ? cs.onErrorContainer : fg),
          const SizedBox(width: 4),
          Text(label,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: meta.error != null ? cs.onErrorContainer : fg)),
        ]),
      ),
    );
  }
}

class OnlineIndicator extends StatelessWidget {
  final bool compact;
  const OnlineIndicator({super.key, this.compact = false});

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final cs = Theme.of(context).colorScheme;
    final (color, label) = app.demoMode
        ? (cs.outline, 'Demo')
        : app.online
            ? (Colors.green, app.outbox.pending > 0 ? 'Online · ${app.outbox.pending} queued' : 'Online')
            : (cs.error, app.outbox.pending > 0 ? 'Offline · ${app.outbox.pending} queued' : 'Offline');
    return Tooltip(
      message: app.lastNetworkError ?? label,
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Container(width: 10, height: 10, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
        if (!compact) ...[
          const SizedBox(width: 6),
          Text(label, style: Theme.of(context).textTheme.labelLarge),
        ],
      ]),
    );
  }
}

class ChatMessage {
  final String role; // customer | agent | company | system
  final String text;
  final ReplyMeta? meta;
  ChatMessage(this.role, this.text, [this.meta]);
}

class ChatBubble extends StatelessWidget {
  final ChatMessage m;
  final double fontSize;
  const ChatBubble(this.m, {super.key, this.fontSize = 20});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    if (m.role == 'system') {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Center(
          child: Text(m.text,
              textAlign: TextAlign.center, style: TextStyle(color: cs.onSurfaceVariant, fontStyle: FontStyle.italic)),
        ),
      );
    }
    final mine = m.role == 'customer';
    final company = m.role == 'company';
    final bg = mine ? cs.primary : (company ? cs.tertiaryContainer : cs.surfaceContainerHigh);
    final fg = mine ? cs.onPrimary : (company ? cs.onTertiaryContainer : cs.onSurface);
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.78),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Column(
            crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
            children: [
              if (company)
                Padding(
                  padding: const EdgeInsets.only(left: 6, bottom: 2),
                  child: Text('From the team', style: Theme.of(context).textTheme.labelMedium),
                ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                decoration: BoxDecoration(
                  color: bg,
                  borderRadius: BorderRadius.only(
                    topLeft: const Radius.circular(22),
                    topRight: const Radius.circular(22),
                    bottomLeft: Radius.circular(mine ? 22 : 6),
                    bottomRight: Radius.circular(mine ? 6 : 22),
                  ),
                ),
                child: Text(m.text, style: TextStyle(fontSize: fontSize, height: 1.3, color: fg)),
              ),
              if (m.meta != null) Padding(padding: const EdgeInsets.only(top: 4, left: 4), child: SourceBadge(m.meta!)),
            ],
          ),
        ),
      ),
    );
  }
}

/// Typing field + mic button.
class ChatInput extends StatefulWidget {
  final void Function(String) onSend;
  final VoidCallback? onMic;
  final bool listening;
  final bool busy;
  final String hint;
  final String partial;
  const ChatInput({
    super.key,
    required this.onSend,
    this.onMic,
    this.listening = false,
    this.busy = false,
    this.hint = 'Type a message…',
    this.partial = '',
  });

  @override
  State<ChatInput> createState() => _ChatInputState();
}

class _ChatInputState extends State<ChatInput> {
  final _c = TextEditingController();

  void _send() {
    final t = _c.text.trim();
    if (t.isEmpty || widget.busy) return;
    _c.clear();
    widget.onSend(t);
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          if (widget.listening)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(widget.partial.isEmpty ? 'Listening…' : widget.partial,
                  style: TextStyle(fontSize: 18, color: cs.primary, fontStyle: FontStyle.italic)),
            ),
          Row(children: [
            if (widget.onMic != null)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: SizedBox(
                  width: 64,
                  height: 64,
                  child: FilledButton(
                    style: FilledButton.styleFrom(
                      shape: const CircleBorder(),
                      padding: EdgeInsets.zero,
                      backgroundColor: widget.listening ? cs.error : cs.primary,
                    ),
                    onPressed: widget.busy ? null : widget.onMic,
                    child: Icon(widget.listening ? Icons.stop : Icons.mic, size: 32),
                  ),
                ),
              ),
            Expanded(
              child: TextField(
                controller: _c,
                style: const TextStyle(fontSize: 20),
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _send(),
                decoration: InputDecoration(
                  hintText: widget.hint,
                  filled: true,
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(32), borderSide: BorderSide.none),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 22, vertical: 18),
                ),
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filledTonal(
              iconSize: 28,
              padding: const EdgeInsets.all(16),
              onPressed: widget.busy ? null : _send,
              icon: widget.busy
                  ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 3))
                  : const Icon(Icons.send),
            ),
          ]),
        ]),
      ),
    );
  }
}

/// On-device model status + download.
class ModelStatusCard extends StatelessWidget {
  final bool compact;
  const ModelStatusCard({super.key, this.compact = false});

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final cs = Theme.of(context).colorScheme;
    final dl = app.download;
    final downloading = dl != null && (dl.state == 'started' || dl.state == 'progress');
    String title;
    String body;
    IconData icon;
    Color color;
    if (app.usingMock) {
      title = 'Mock AI';
      body = app.mockForced
          ? 'Firebase could not start (${app.firebaseError ?? 'not configured'}). Using the offline rule-based mock.'
          : 'Offline rule-based mock selected in Settings. Replies are deterministic.';
      icon = Icons.science_outlined;
      color = cs.outline;
    } else if (!app.ai.supportsOnDevice) {
      title = 'Cloud inference';
      body = 'This platform has no on-device model; Gemini runs in the cloud via Firebase AI Logic.';
      icon = Icons.cloud_outlined;
      color = cs.secondary;
    } else {
      switch (app.modelStatus) {
        case ModelStatus.available:
          title = 'On-device model ready';
          body = 'Gemini Nano runs on this device. Conversations stay local when possible.';
          icon = Icons.verified_outlined;
          color = Colors.green;
        case ModelStatus.downloadable:
          title = 'On-device model available to download';
          body = 'Download Gemini Nano for private, low-latency replies. Until then, replies come from the cloud.';
          icon = Icons.download_outlined;
          color = cs.primary;
        case ModelStatus.downloading:
          title = 'On-device model downloading';
          body = 'Replies come from the cloud until the download finishes.';
          icon = Icons.downloading;
          color = cs.primary;
        case ModelStatus.unavailable:
          title = 'On-device model not supported';
          body = 'This device cannot run Gemini Nano. Replies come from the cloud.';
          icon = Icons.cloud_outlined;
          color = cs.secondary;
        default:
          title = 'Checking on-device model…';
          body = 'Asking Firebase AI Logic whether Gemini Nano is available.';
          icon = Icons.hourglass_empty;
          color = cs.outline;
      }
    }
    final privacyWarn = app.config.onDeviceOnly && !app.hasOnDeviceModel && !app.usingMock;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(icon, color: color),
            const SizedBox(width: 10),
            Expanded(child: Text(title, style: Theme.of(context).textTheme.titleMedium)),
            IconButton(tooltip: 'Refresh', onPressed: app.refreshModelStatus, icon: const Icon(Icons.refresh)),
          ]),
          if (!compact) Text(body),
          if (privacyWarn)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text('Privacy: on-device only. This agent will not answer until the on-device model is ready.',
                  style: TextStyle(color: cs.error)),
            ),
          if (downloading) ...[
            const SizedBox(height: 12),
            const LinearProgressIndicator(),
            const SizedBox(height: 4),
            Text(dl.bytes > 0 ? '${(dl.bytes / 1e6).toStringAsFixed(1)} MB downloaded' : 'Starting download…'),
          ],
          if (dl?.state == 'failed')
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text('Download failed: ${dl!.error ?? 'unknown error'}', style: TextStyle(color: cs.error)),
            ),
          if (dl?.state == 'completed')
            const Padding(padding: EdgeInsets.only(top: 8), child: Text('Download complete.')),
          if (!app.usingMock && app.ai.supportsOnDevice && app.modelStatus == ModelStatus.downloadable && !downloading)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: FilledButton.icon(
                onPressed: app.startDownload,
                icon: const Icon(Icons.download),
                label: const Text('Download on-device model'),
              ),
            ),
        ]),
      ),
    );
  }
}

class TaskBanners extends StatelessWidget {
  final void Function(String text)? onAct;
  const TaskBanners({super.key, this.onAct});

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    if (app.tasks.isEmpty) return const SizedBox.shrink();
    final cs = Theme.of(context).colorScheme;
    return Column(
      children: [
        for (final t in app.tasks.take(3))
          MaterialBanner(
            backgroundColor: cs.primaryContainer,
            leading: Icon(Icons.assignment_outlined, color: cs.onPrimaryContainer),
            content: Text('Instruction from the team: ${t.text}',
                style: TextStyle(fontSize: 18, color: cs.onPrimaryContainer)),
            actions: [
              if (onAct != null)
                TextButton(
                    onPressed: () {
                      onAct!(t.text);
                      app.dismissTask(t);
                    },
                    child: const Text('Announce')),
              TextButton(onPressed: () => app.dismissTask(t), child: const Text('Done')),
            ],
          ),
      ],
    );
  }
}
