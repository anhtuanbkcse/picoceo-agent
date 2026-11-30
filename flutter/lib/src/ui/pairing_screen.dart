import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../protocol/api_client.dart';
import '../protocol/pairing.dart';
import 'widgets.dart';

/// Pair this device with an agent created in the PicoCEO console:
/// scan the QR code or paste the pairing link / token.
class PairingScreen extends StatefulWidget {
  const PairingScreen({super.key});

  @override
  State<PairingScreen> createState() => _PairingScreenState();
}

class _PairingScreenState extends State<PairingScreen> {
  final _link = TextEditingController();
  final _api = TextEditingController();
  final _name = TextEditingController();
  bool _busy = false;
  String? _error;
  bool _scanning = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_name.text.isEmpty) _name.text = AppScope.read(context).deviceName;
  }

  @override
  void dispose() {
    _link.dispose();
    _api.dispose();
    _name.dispose();
    super.dispose();
  }

  bool get _needsApi {
    final p = parsePairing(_link.text);
    return p != null && p.api == null;
  }

  Future<void> _pair([String? input]) async {
    final app = AppScope.read(context);
    final text = (input ?? _link.text).trim();
    setState(() {
      _busy = true;
      _error = null;
      _scanning = false;
    });
    try {
      await app.setDeviceName(_name.text);
      await app.pair(text, apiOverride: _api.text.trim().isEmpty ? null : _api.text.trim());
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Paired as ${app.config.name}')));
      Navigator.of(context).pop();
    } on ApiException catch (e) {
      setState(() => _error = e.status == 400 ? e.message : e.readable);
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _onDetect(BarcodeCapture cap) {
    if (_busy) return;
    for (final b in cap.barcodes) {
      final v = b.rawValue;
      if (v != null && parsePairing(v) != null) {
        _link.text = v;
        if (parsePairing(v)!.api == null && _api.text.isEmpty) {
          setState(() {
            _scanning = false;
            _error = 'This code has no server address — enter the server URL below.';
          });
          return;
        }
        _pair(v);
        return;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final canScan = !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);
    return Scaffold(
      appBar: AppBar(title: const Text('Pair with your company')),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 640),
          child: ListView(padding: const EdgeInsets.all(20), children: [
            Text(
              'In the PicoCEO console open Simple mode → Agents → New agent. '
              'Scan the QR code it shows, or paste the pairing link.',
              style: Theme.of(context).textTheme.bodyLarge,
            ),
            const SizedBox(height: 16),
            if (canScan)
              _scanning
                  ? ClipRRect(
                      borderRadius: BorderRadius.circular(16),
                      child: SizedBox(
                        height: 320,
                        child: Stack(children: [
                          MobileScanner(onDetect: _onDetect),
                          Positioned(
                            right: 8,
                            top: 8,
                            child: IconButton.filled(
                                onPressed: () => setState(() => _scanning = false), icon: const Icon(Icons.close)),
                          ),
                        ]),
                      ),
                    )
                  : FilledButton.icon(
                      style: FilledButton.styleFrom(padding: const EdgeInsets.all(20)),
                      onPressed: _busy ? null : () => setState(() => _scanning = true),
                      icon: const Icon(Icons.qr_code_scanner, size: 28),
                      label: const Text('Scan QR code', style: TextStyle(fontSize: 18)),
                    ),
            const SizedBox(height: 20),
            TextField(
              controller: _link,
              minLines: 1,
              maxLines: 4,
              onChanged: (_) => setState(() {}),
              decoration: const InputDecoration(
                labelText: 'Pairing link or code',
                hintText: 'https://…/#pair=pca1.…&api=https://…',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            if (_needsApi || _api.text.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: TextField(
                  controller: _api,
                  keyboardType: TextInputType.url,
                  decoration: const InputDecoration(
                    labelText: 'Server URL',
                    hintText: 'https://cloud.picoceo.com',
                    border: OutlineInputBorder(),
                  ),
                ),
              ),
            TextField(
              controller: _name,
              decoration: const InputDecoration(labelText: 'Device name', hintText: 'Lobby tablet', border: OutlineInputBorder()),
            ),
            const SizedBox(height: 16),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Text(_error!, style: TextStyle(color: cs.error, fontSize: 16)),
              ),
            FilledButton(
              style: FilledButton.styleFrom(padding: const EdgeInsets.all(18)),
              onPressed: _busy || parsePairing(_link.text) == null ? null : () => _pair(),
              child: _busy
                  ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 3))
                  : const Text('Pair this device', style: TextStyle(fontSize: 18)),
            ),
          ]),
        ),
      ),
    );
  }
}
