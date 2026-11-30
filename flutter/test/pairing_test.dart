import 'package:flutter_test/flutter_test.dart';
import 'package:picoceo_agent/src/protocol/pairing.dart';

void main() {
  const tok = 'pca1.eyJ0IjoicGFpciJ9.0a1b2c3d4e5f';

  test('full link with hash parameters', () {
    final p = parsePairing('https://agent.picoceo.com/#pair=$tok&api=https%3A%2F%2Fcloud.picoceo.com');
    expect(p?.token, tok);
    expect(p?.api, 'https://cloud.picoceo.com');
  });

  test('api with port and path is normalised to origin', () {
    final p = parsePairing('http://localhost:5173/#pair=$tok&api=http://localhost:8787/some/path/');
    expect(p?.api, 'http://localhost:8787');
  });

  test('query-string form and hash-route form', () {
    expect(parsePairing('https://a.example/?pair=$tok&api=https://b.example')?.api, 'https://b.example');
    expect(parsePairing('https://a.example/#/?pair=$tok&api=https://b.example')?.token, tok);
  });

  test('missing api falls back to the link origin', () {
    expect(parsePairing('https://cloud.picoceo.com/agent/#pair=$tok')?.api, 'https://cloud.picoceo.com');
  });

  test('bare token has no api', () {
    final p = parsePairing('  $tok  ');
    expect(p?.token, tok);
    expect(p?.api, isNull);
  });

  test('fragment without scheme', () {
    final p = parsePairing('pair=$tok&api=https://x.example');
    expect(p?.token, tok);
    expect(p?.api, 'https://x.example');
  });

  test('invalid inputs', () {
    expect(parsePairing(''), isNull);
    expect(parsePairing('https://example.com/#foo=bar'), isNull);
    expect(parsePairing('hello'), isNull);
    expect(normalizeOrigin('ftp://x'), isNull);
    expect(normalizeOrigin('not a url'), isNull);
  });
}
