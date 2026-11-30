import 'package:flutter/material.dart';

import '../protocol/demo_configs.dart';
import 'pairing_screen.dart';
import 'widgets.dart';

class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  Future<void> _confirmUnpair(BuildContext context) async {
    final app = AppScope.read(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Unpair this device?'),
        content: Text(app.outbox.pending > 0
            ? '${app.outbox.pending} report(s) have not reached the company yet and will be discarded.'
            : 'The device goes back to Demo mode. You will need a new pairing code to reconnect.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Unpair')),
        ],
      ),
    );
    if (ok == true) await app.unpair();
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final t = Theme.of(context).textTheme;
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text('Company', style: t.titleLarge),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(
                  child: Text(app.paired ? 'Paired' : 'Demo mode (not paired)', style: t.titleMedium),
                ),
                const OnlineIndicator(),
              ]),
              const SizedBox(height: 8),
              if (app.paired) ...[
                Text('Agent: ${app.config.name} (${app.config.kind})'),
                Text('Company: ${app.config.companyName}'),
                Text('Reports to: ${app.config.reportsTo}'),
                Text('Server: ${app.apiOrigin}'),
                Text('Privacy: ${app.config.onDeviceOnly ? 'on-device only' : 'prefer on-device'}'),
                Text('Outbox: ${app.outbox.pending} pending${app.outbox.lastError == null ? '' : ' — ${app.outbox.lastError}'}'),
                const SizedBox(height: 12),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  OutlinedButton.icon(
                      onPressed: app.refreshConfig, icon: const Icon(Icons.sync), label: const Text('Refresh config')),
                  OutlinedButton.icon(
                      onPressed: () => app.outbox.flush(force: true),
                      icon: const Icon(Icons.outbox),
                      label: const Text('Send queued reports')),
                  FilledButton.tonalIcon(
                      onPressed: () => _confirmUnpair(context), icon: const Icon(Icons.link_off), label: const Text('Unpair')),
                ]),
              ] else ...[
                const Text('Try the agent with a built-in sample company, or pair it with your PicoCEO company.'),
                const SizedBox(height: 12),
                SegmentedButton<int>(
                  segments: [
                    for (var i = 0; i < demoConfigs.length; i++)
                      ButtonSegment(
                        value: i,
                        label: Text(demoConfigs[i].kind == 'orders' ? 'Restaurant orders' : 'Café reception'),
                        icon: Icon(demoConfigs[i].kind == 'orders' ? Icons.restaurant_menu : Icons.waving_hand_outlined),
                      ),
                  ],
                  selected: {app.demoIndex},
                  onSelectionChanged: (s) => app.setDemo(s.first),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const PairingScreen())),
                  icon: const Icon(Icons.qr_code_2),
                  label: const Text('Pair with a company'),
                ),
              ],
            ]),
          ),
        ),
        const SizedBox(height: 16),
        Text('AI', style: t.titleLarge),
        const ModelStatusCard(),
        Card(
          child: SwitchListTile(
            title: const Text('Use mock AI (offline demo)'),
            subtitle: Text(app.mockForced
                ? 'Forced on: Firebase is not available on this device.'
                : 'Deterministic, rule-based replies without Firebase. Real backend: ${app.mockForced ? '-' : 'Firebase AI Logic'}'),
            value: app.usingMock,
            onChanged: app.mockForced ? null : app.setUseMock,
          ),
        ),
        const SizedBox(height: 16),
        Text('Recent reports', style: t.titleLarge),
        if (app.activity.isEmpty)
          const Padding(padding: EdgeInsets.all(8), child: Text('Nothing reported yet.'))
        else
          for (final a in app.activity.take(20))
            Card(
              child: ListTile(
                leading: Icon(switch (a.event.kind) {
                  'lead' => Icons.person_search,
                  'order' => Icons.receipt_long,
                  'visit' => Icons.badge_outlined,
                  'handoff' => Icons.support_agent,
                  _ => Icons.note_outlined,
                }),
                title: Text(a.event.text),
                subtitle: Text(
                    '${a.event.kind} · ${a.event.at.substring(11, 19)} UTC${a.event.inference == null ? '' : ' · ${a.event.inference}'}${a.demo ? ' · demo (not sent)' : ''}'),
              ),
            ),
      ]),
    );
  }
}
