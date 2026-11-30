import 'package:flutter/material.dart';

import '../protocol/models.dart';
import 'orders_screen.dart';
import 'pairing_screen.dart';
import 'reception_screen.dart';
import 'settings_screen.dart';
import 'widgets.dart';

class AgentHome extends StatefulWidget {
  const AgentHome({super.key});

  @override
  State<AgentHome> createState() => _AgentHomeState();
}

class _AgentHomeState extends State<AgentHome> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => AppScope.read(context).start());
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final cfg = app.config;
    final cs = Theme.of(context).colorScheme;
    final narrow = MediaQuery.sizeOf(context).width < 600;
    final Widget body = switch (cfg.agentKind) {
      AgentKind.reception => const ReceptionScreen(),
      AgentKind.orders => const OrdersScreen(),
      AgentKind.secretary => const _Unsupported(
          'Meeting secretary agents run in the web app (they need a laptop microphone and long transcripts). '
          'Open the agent link in a browser.'),
      AgentKind.unknown => _Unsupported('Unknown agent kind "${cfg.kind}". Update the app.'),
    };
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 16,
        title: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(cfg.companyName.isEmpty ? 'PICOCEO Agent' : cfg.companyName,
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
          Text('${cfg.name} · ${cfg.kind == 'orders' ? 'Orders' : cfg.kind == 'reception' ? 'Reception' : cfg.kind}',
              style: TextStyle(fontSize: 14, color: cs.onSurfaceVariant)),
        ]),
        actions: [
          Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: OnlineIndicator(compact: narrow)),
          if (app.usingMock && !narrow)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: Chip(avatar: Icon(Icons.science_outlined, size: 18), label: Text('Mock AI')),
            ),
          if (app.demoMode && narrow)
            IconButton(
              tooltip: 'Pair',
              onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const PairingScreen())),
              icon: const Icon(Icons.qr_code_2),
            ),
          if (app.demoMode && !narrow)
            TextButton.icon(
              onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const PairingScreen())),
              icon: const Icon(Icons.qr_code_2),
              label: const Text('Pair'),
            ),
          IconButton(
            tooltip: 'Settings',
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SettingsScreen())),
            icon: const Icon(Icons.settings_outlined),
          ),
        ],
      ),
      body: Column(children: [
        if (app.mockForced)
          MaterialBanner(
            backgroundColor: cs.errorContainer,
            content: Text(
              'Firebase is not available (${app.firebaseError ?? 'not configured'}). Running with the offline mock AI.',
              style: TextStyle(color: cs.onErrorContainer),
            ),
            actions: const [SizedBox.shrink()],
          ),
        if (app.demoMode)
          Container(
            width: double.infinity,
            color: cs.secondaryContainer,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Text('Demo mode — sample company. Reports stay on this device.',
                style: TextStyle(color: cs.onSecondaryContainer)),
          ),
        Expanded(child: KeyedSubtree(key: ValueKey('${cfg.id}|${cfg.kind}'), child: body)),
      ]),
    );
  }
}

class _Unsupported extends StatelessWidget {
  final String text;
  const _Unsupported(this.text);

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.desktop_windows_outlined, size: 64, color: Theme.of(context).colorScheme.outline),
            const SizedBox(height: 16),
            Text('Not supported on mobile', style: Theme.of(context).textTheme.headlineSmall),
            const SizedBox(height: 8),
            Text(text, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodyLarge),
          ]),
        ),
      );
}
