import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../protocol/models.dart';

/// What the face is doing.
enum FaceState { idle, listening, thinking, speaking }

String faceStateLabel(FaceState s, String name) => switch (s) {
      FaceState.listening => 'Listening…',
      FaceState.thinking => 'Thinking…',
      FaceState.speaking => '$name is speaking',
      FaceState.idle => 'Tap my face to talk',
    };

/// The company-chosen face, animated: breathing and blinking at rest, a
/// ripple while listening, a spinning arc while thinking, and a mouth that
/// follows [mouth] while speaking. Mirrors web/lib/face.js.
class AgentFaceView extends StatefulWidget {
  final AgentFace face;
  final FaceState state;
  final ValueListenable<double> mouth;
  final String name;
  const AgentFaceView({super.key, required this.face, required this.state, required this.mouth, this.name = 'Agent'});

  @override
  State<AgentFaceView> createState() => _AgentFaceViewState();
}

class _AgentFaceViewState extends State<AgentFaceView> with SingleTickerProviderStateMixin {
  late final AnimationController _clock = AnimationController(vsync: this, duration: const Duration(seconds: 6))..repeat();
  ImageProvider? _photo;
  String _photoSrc = '';

  @override
  void dispose() {
    _clock.dispose();
    super.dispose();
  }

  ImageProvider? _photoFor(AgentFace f) {
    if (f.style != 'photo' || f.image.isEmpty) return null;
    if (f.image == _photoSrc) return _photo;
    _photoSrc = f.image;
    try {
      _photo = f.image.startsWith('data:')
          ? MemoryImage(base64Decode(f.image.substring(f.image.indexOf(',') + 1)))
          : NetworkImage(f.image) as ImageProvider;
    } catch (_) {
      _photo = null;
    }
    return _photo;
  }

  @override
  Widget build(BuildContext context) {
    final photo = _photoFor(widget.face);
    return Semantics(
      label: "${widget.name}'s face",
      image: true,
      child: AspectRatio(
        aspectRatio: 1,
        child: AnimatedBuilder(
          animation: Listenable.merge([_clock, widget.mouth]),
          builder: (context, _) {
            final painter = _FacePainter(
              face: widget.face,
              state: widget.state,
              t: _clock.value,
              mouth: widget.state == FaceState.speaking ? widget.mouth.value : 0,
              hasPhoto: photo != null,
            );
            if (photo == null) return CustomPaint(painter: painter);
            // Photo face: the picture in a circle, the painter draws the rings.
            return Stack(fit: StackFit.expand, children: [
              Center(
                child: FractionallySizedBox(
                  widthFactor: 156 / 200,
                  heightFactor: 156 / 200,
                  child: ClipOval(
                    child: Image(
                      image: photo,
                      fit: BoxFit.cover,
                      gaplessPlayback: true,
                      errorBuilder: (_, __, ___) => ColoredBox(color: Color(widget.face.color)),
                    ),
                  ),
                ),
              ),
              CustomPaint(painter: painter),
            ]);
          },
        ),
      ),
    );
  }
}

Color _shade(Color c, double amt) {
  int ch(double v) => (amt >= 0 ? v * 255 + (255 - v * 255) * amt : v * 255 * (1 + amt)).round().clamp(0, 255);
  return Color.fromARGB(255, ch(c.r), ch(c.g), ch(c.b));
}

class _FacePainter extends CustomPainter {
  final AgentFace face;
  final FaceState state;
  final double t; // 0..1, loops every 6 s
  final double mouth;
  final bool hasPhoto;
  _FacePainter({required this.face, required this.state, required this.t, required this.mouth, required this.hasPhoto});

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.shortestSide / 200;
    canvas.save();
    canvas.translate((size.width - 200 * s) / 2, (size.height - 200 * s) / 2);
    canvas.scale(s);
    final c = Color(face.color), light = _shade(c, 0.45), dark = _shade(c, -0.55);

    // Breathing at rest.
    if (state == FaceState.idle) {
      final k = 1 + 0.025 * math.sin(t * 2 * math.pi * 1.33);
      canvas.translate(100, 100);
      canvas.scale(k);
      canvas.translate(-100, -100);
    }
    // Glow while speaking.
    if (state == FaceState.speaking) {
      canvas.drawCircle(const Offset(100, 100), 84,
          Paint()..color = c.withValues(alpha: .35)..maskFilter = MaskFilter.blur(BlurStyle.normal, 6 + mouth * 20));
    }
    // Ripple while listening.
    if (state == FaceState.listening) {
      final p = (t * 4) % 1;
      canvas.drawCircle(const Offset(100, 100), 80 + p * 18,
          Paint()..style = PaintingStyle.stroke..strokeWidth = 3..color = c.withValues(alpha: (1 - p) * .7));
    }

    // Blink: eyes shut briefly near the end of each 6 s loop.
    final blink = state == FaceState.listening ? 1.12 : ((t > .93 && t < .97) ? .08 : 1.0);
    final look = state == FaceState.thinking ? -5.0 : 0.0;
    final open = .3 + mouth * 1.15;

    switch (face.style) {
      case 'orb':
        canvas.drawCircle(const Offset(100, 100), 80, Paint()
          ..shader = RadialGradient(colors: [Colors.white.withValues(alpha: .95), light, c.withValues(alpha: .15)], stops: const [0, .35, 1])
              .createShader(Rect.fromCircle(center: const Offset(100, 100), radius: 80)));
        canvas.drawCircle(const Offset(100, 100), 44 * (.9 + mouth * .28), Paint()..color = c);
        canvas.drawCircle(const Offset(100, 100), 62, Paint()..style = PaintingStyle.stroke..strokeWidth = 2..color = light.withValues(alpha: .6));
      case 'robot':
        final stroke = Paint()..color = dark..strokeWidth = 5..strokeCap = StrokeCap.round;
        canvas.drawLine(const Offset(100, 34), const Offset(100, 16), stroke);
        final bulb = state == FaceState.listening ? .35 + .65 * (0.5 + 0.5 * math.sin(t * 2 * math.pi * 6)) : 1.0;
        canvas.drawCircle(const Offset(100, 13), 8, Paint()..color = light.withValues(alpha: bulb));
        final head = RRect.fromRectAndRadius(const Rect.fromLTWH(34, 34, 132, 128), const Radius.circular(30));
        canvas.drawRRect(head, Paint()..color = c);
        canvas.drawRRect(head, Paint()..style = PaintingStyle.stroke..strokeWidth = 4..color = dark);
        canvas.drawRRect(RRect.fromRectAndRadius(const Rect.fromLTWH(50, 58, 100, 44), const Radius.circular(14)), Paint()..color = dark);
        for (final x in [75.0, 125.0]) {
          canvas.drawRRect(
              RRect.fromRectAndRadius(Rect.fromCenter(center: Offset(x, 80 + look), width: 22, height: 24 * blink), const Radius.circular(6)),
              Paint()..color = light);
        }
        canvas.drawRRect(
            RRect.fromRectAndRadius(Rect.fromCenter(center: const Offset(100, 132), width: 68, height: 20 * open.clamp(.3, 1.3)), const Radius.circular(6)),
            Paint()..color = dark);
      case 'minimal':
        canvas.drawCircle(const Offset(100, 100), 78, Paint()..color = dark);
        for (final x in [72.0, 128.0]) {
          canvas.drawRRect(
              RRect.fromRectAndRadius(Rect.fromCenter(center: Offset(x, 90 + look), width: 20, height: 40 * blink), const Radius.circular(10)),
              Paint()..color = light);
        }
        canvas.drawRRect(
            RRect.fromRectAndRadius(Rect.fromCenter(center: const Offset(100, 136), width: 36, height: 12 * open), const Radius.circular(6)),
            Paint()..color = c);
      case 'photo':
        if (!hasPhoto) canvas.drawCircle(const Offset(100, 100), 78, Paint()..color = c);
        canvas.drawCircle(const Offset(100, 100), 81, Paint()..style = PaintingStyle.stroke..strokeWidth = 4..color = c);
        canvas.drawCircle(const Offset(100, 100), 80,
            Paint()..style = PaintingStyle.stroke..strokeWidth = 4 + mouth * 8..color = light.withValues(alpha: .12 + mouth * .88));
      default: // friendly
        canvas.drawCircle(const Offset(100, 100), 78, Paint()
          ..shader = RadialGradient(center: const Alignment(-.2, -.3), radius: .75, colors: [light, c])
              .createShader(Rect.fromCircle(center: const Offset(100, 100), radius: 78)));
        for (final x in [72.0, 128.0]) {
          canvas.drawOval(Rect.fromCenter(center: Offset(x, 88 + look), width: 20, height: 26 * blink), Paint()..color = dark);
          if (blink > .5) canvas.drawCircle(Offset(x + 3, 83 + look), 3.5, Paint()..color = Colors.white);
        }
        final cheek = Paint()..color = light.withValues(alpha: .7);
        canvas.drawOval(Rect.fromCenter(center: const Offset(58, 114), width: 22, height: 12), cheek);
        canvas.drawOval(Rect.fromCenter(center: const Offset(142, 114), width: 22, height: 12), cheek);
        if (state == FaceState.speaking) {
          canvas.drawOval(Rect.fromCenter(center: const Offset(100, 128), width: 40, height: 24 * open), Paint()..color = dark);
        } else {
          final smile = Path()
            ..moveTo(80, 122)
            ..quadraticBezierTo(100, 142, 120, 122);
          canvas.drawPath(smile, Paint()..style = PaintingStyle.stroke..strokeWidth = 6..strokeCap = StrokeCap.round..color = dark);
        }
    }

    // Spinning arc while thinking.
    if (state == FaceState.thinking) {
      canvas.drawArc(Rect.fromCircle(center: const Offset(100, 100), radius: 96), t * 2 * math.pi * 5, .75, false,
          Paint()..style = PaintingStyle.stroke..strokeWidth = 4..strokeCap = StrokeCap.round..color = light);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_FacePainter o) =>
      o.t != t || o.mouth != mouth || o.state != state || o.face != face || o.hasPhoto != hasPhoto;
}
