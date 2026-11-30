import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:picoceo_agent/main.dart';
import 'package:picoceo_agent/src/ai/mock_ai.dart';
import 'package:picoceo_agent/src/app_state.dart';
import 'package:picoceo_agent/src/protocol/models.dart';
import 'package:picoceo_agent/src/protocol/store.dart';
import 'package:picoceo_agent/src/ui/agent_face.dart';

const png = 'data:image/png;base64,iVBORw0KGgo=';

void main() {
  group('AgentFace', () {
    test('defaults and validation never break the device', () {
      expect(AgentFace.fromJson(null), AgentFace.fallback);
      expect(AgentFace.fromJson({'style': 'clown', 'color': 'teal'}), AgentFace.fallback);
      final r = AgentFace.fromJson({'style': 'Robot', 'color': '#AA11FF', 'image': png});
      expect(r.style, 'robot');
      expect(r.hex, '#aa11ff');
      expect(r.image, '', reason: 'only the photo face carries an image');
      expect(AgentFace.fromJson({'style': 'photo', 'image': png}).image, png);
      expect(AgentFace.fromJson({'style': 'photo', 'image': 'javascript:alert(1)'}).style, 'friendly');
      expect(AgentFace.fromJson({'style': 'photo', 'image': 'http://plain.example/f.png'}).style, 'friendly');
    });

    test('round-trips through AgentConfig JSON', () {
      final cfg = AgentConfig.fromJson({
        'id': 'a',
        'name': 'Maya',
        'kind': 'reception',
        'face': {'style': 'photo', 'color': '#ff8800', 'image': png},
      });
      expect(cfg.face.style, 'photo');
      final again = AgentConfig.fromJson(cfg.toJson());
      expect(again.face, cfg.face);
      expect(AgentConfig.fromJson({'id': 'b'}).face, AgentFace.fallback, reason: 'configs from before faces existed');
    });
  });

  test('mouthTrack opens on vowels and closes on pauses', () {
    final t = mouthTrack('Hi, Anna.');
    expect(t.every((v) => v >= 0 && v <= 1), isTrue);
    expect(t[1], greaterThan(.8));
    expect(t[2], 0);
    expect(t[0], lessThan(t[1]));
    expect(mouthTrack(''), [0]);
    expect(mouthTrack('Chào bạn').any((v) => v > .8), isTrue);
  });

  test('faceStateLabel', () {
    expect(faceStateLabel(FaceState.listening, 'Lan'), 'Listening…');
    expect(faceStateLabel(FaceState.speaking, 'Lan'), 'Lan is speaking');
  });

  testWidgets('voice mode: the face on top, captions below, and a chat-mode switch', (tester) async {
    tester.view.physicalSize = const Size(800, 1280); // a portrait tablet
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final store = MemoryStore();
    final state = AppState(
      store: store,
      firebaseReady: false,
      isAndroid: false,
      platform: 'web',
      realAi: MockAi(latency: Duration.zero),
    );
    await tester.pumpWidget(PicoAgentApp(state: state));
    await tester.pump();

    expect(find.byKey(const Key('agent-face')), findsOneWidget);
    expect(find.byType(AgentFaceView), findsOneWidget);
    expect(find.text('Tap my face to talk'), findsOneWidget);
    // The face sits above the conversation.
    final faceY = tester.getCenter(find.byType(AgentFaceView)).dy;
    final greetingY = tester.getCenter(find.textContaining('Lantern').first).dy;
    expect(faceY, lessThan(greetingY));

    // Typing still works; the reply appears as a caption.
    await tester.enterText(find.byType(TextField), 'What are your opening hours?');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.textContaining('Opening hours'), findsWidgets);

    // Switch to chat mode: no face, and the choice is remembered.
    await tester.tap(find.byKey(const Key('voice-mode-toggle')));
    await tester.pump();
    expect(find.byType(AgentFaceView), findsNothing);
    expect(store.data['settings.voiceMode'], '0');
    expect(find.text('Voice mode'), findsOneWidget);

    // A new face from the company is drawn without a restart.
    await tester.tap(find.byKey(const Key('voice-mode-toggle')));
    await tester.pump();
    expect(tester.widget<AgentFaceView>(find.byType(AgentFaceView)).face.style, 'friendly');

    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
    state.dispose();
  });
}
