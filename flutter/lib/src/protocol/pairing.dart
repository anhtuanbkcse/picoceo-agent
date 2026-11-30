/// Result of parsing a pairing link / QR payload.
class PairingInfo {
  final String token;

  /// Control-plane origin (scheme://host[:port]) — null when only a bare
  /// token was supplied.
  final String? api;

  const PairingInfo(this.token, this.api);

  @override
  String toString() => 'PairingInfo(token: ${token.length} chars, api: $api)';
}

final _tokenRe = RegExp(r'^pca1\.[A-Za-z0-9_\-=]+\.[0-9a-fA-F]+$');

bool looksLikeToken(String s) => _tokenRe.hasMatch(s.trim());

/// Normalises an origin: keeps scheme://host[:port], drops path/query/fragment
/// and trailing slashes. Returns null when it is not an http(s) origin.
String? normalizeOrigin(String? raw) {
  if (raw == null) return null;
  final s = raw.trim();
  if (s.isEmpty) return null;
  final uri = Uri.tryParse(s);
  if (uri == null || !(uri.scheme == 'http' || uri.scheme == 'https')) {
    return null;
  }
  if (uri.host.isEmpty) return null;
  return uri.hasPort ? '${uri.scheme}://${uri.host}:${uri.port}' : '${uri.scheme}://${uri.host}';
}

/// Parses `<AGENT_APP_URL>/#pair=<token>&api=<origin>`, the same parameters
/// in the query string, or a bare `pca1.…` token. Returns null when the input
/// contains no pairing token.
PairingInfo? parsePairing(String input) {
  final s = input.trim();
  if (s.isEmpty) return null;
  if (looksLikeToken(s)) return PairingInfo(s, null);

  final params = <String, String>{};
  void absorb(String part) {
    if (part.isEmpty) return;
    for (final kv in part.split('&')) {
      final i = kv.indexOf('=');
      if (i <= 0) continue;
      final k = kv.substring(0, i).trim();
      var v = kv.substring(i + 1).trim();
      try {
        v = Uri.decodeComponent(v);
      } catch (_) {}
      params[k] = v;
    }
  }

  final hash = s.indexOf('#');
  final q = s.indexOf('?');
  if (q >= 0) absorb(s.substring(q + 1, hash > q ? hash : s.length));
  if (hash >= 0) {
    var frag = s.substring(hash + 1);
    if (frag.startsWith('/')) frag = frag.substring(1);
    if (frag.startsWith('?')) frag = frag.substring(1);
    absorb(frag);
  }
  if (hash < 0 && q < 0 && s.contains('pair=')) absorb(s);

  final token = params['pair'];
  if (token == null || token.isEmpty) return null;

  var api = normalizeOrigin(params['api']);
  // No explicit api: assume the control plane serves the agent app.
  api ??= normalizeOrigin(s.substring(0, hash >= 0 ? hash : (q >= 0 ? q : s.length)));
  return PairingInfo(token, api);
}
