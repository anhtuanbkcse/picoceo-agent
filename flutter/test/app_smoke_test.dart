import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:picoceo_agent/main.dart';
import 'package:picoceo_agent/src/ai/mock_ai.dart';
import 'package:picoceo_agent/src/app_state.dart';
import 'package:picoceo_agent/src/protocol/store.dart';

void main() {
  testWidgets('launches in demo mode with mock AI when Firebase is unavailable', (tester) async {
    tester.view.physicalSize = const Size(1280, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final state = AppState(
      store: MemoryStore(),
      firebaseReady: false,
      firebaseError: 'test',
      isAndroid: false,
      platform: 'web',
      realAi: MockAi(latency: Duration.zero),
    );
    await tester.pumpWidget(PicoAgentApp(state: state));
    await tester.pump();

    expect(state.demoMode, isTrue);
    expect(state.usingMock, isTrue);
    expect(find.textContaining('Lantern'), findsWidgets);
    expect(find.textContaining('Firebase is not available'), findsOneWidget);

    await tester.enterText(find.byType(TextField), 'What are your opening hours?');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.textContaining('Opening hours'), findsWidgets);
    expect(find.textContaining('Mock ·'), findsOneWidget);

    // Switch the demo to restaurant orders.
    await state.setDemo(1);
    await tester.pump();
    expect(find.text('Your order'), findsOneWidget);
    state.dispose();
  });

  testWidgets('phone layout: orders chat builds a cart and confirms', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final store = MemoryStore()..data['settings.demo'] = '1';
    final state = AppState(
      store: store,
      firebaseReady: false,
      isAndroid: true,
      platform: 'android',
      realAi: MockAi(latency: Duration.zero),
    );
    await tester.pumpWidget(PicoAgentApp(state: state));
    await tester.pump();
    await tester.enterText(find.byType(TextField), 'Two Pho Bo please, table 3');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('Pho Bo'), findsOneWidget);
    expect(find.text('Table 3'), findsOneWidget);
    expect(find.text('Total: 130,000 VND'), findsOneWidget);
    await tester.tap(find.text('Confirm'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(state.activity.first.event.kind, 'order');
    expect(state.activity.first.event.data?['items'], [
      {'name': 'Pho Bo', 'qty': 2}
    ]);
    await tester.pump(const Duration(seconds: 3));
    state.dispose();
  });
}
