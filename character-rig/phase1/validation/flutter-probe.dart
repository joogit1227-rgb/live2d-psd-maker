import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

// The runner copies the unchanged prototype sources into this harness app.
import 'rig_view.dart' show RigPainter;
import 'scene.dart';

const prefix = 'assets/audit/';
const angles = [0, 15, 30, 45, 60, 75, 90];

Future<Json> manifest(String name) async =>
    jsonDecode(await rootBundle.loadString('$prefix$name.json')) as Json;

Future<Map<String, ui.Image>> loadImages(Json data) async {
  final textures = <String, ui.Image>{};
  for (final asset in objects(data['assets'])) {
    final bytes = await rootBundle.load(prefix + (asset['path'] as String));
    final codec = await ui.instantiateImageCodec(
      bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes),
    );
    try {
      textures[asset['id'] as String] = (await codec.getNextFrame()).image;
    } finally {
      codec.dispose();
    }
  }
  return textures;
}

Future<void> captureStatic(String name, Directory output) async {
  final data = await manifest(name);
  final scene = Scene(data);
  final images = await loadImages(data);
  for (final angle in angles) {
    final frame = scene.evaluate(
      SceneInput(
        'hinge',
        angle.toDouble(),
        'blink',
        angle >= 45 ? 'closed' : 'open',
      ),
    );
    final recorder = ui.PictureRecorder();
    RigPainter(
      frame.draws,
      images,
      64,
      64,
      useMesh: true,
    ).paint(Canvas(recorder), const Size(512, 512));
    final picture = recorder.endRecording();
    final image = await picture.toImage(512, 512);
    final pixels = (await image.toByteData(format: ui.ImageByteFormat.png))!;
    await File('${output.path}/$name-$angle.png').writeAsBytes(
      pixels.buffer.asUint8List(pixels.offsetInBytes, pixels.lengthInBytes),
    );
    image.dispose();
    picture.dispose();
  }
  for (final image in images.values) {
    image.dispose();
  }
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final evidence = Directory('${Directory.systemTemp.path}/phase1-audit')
    ..createSync(recursive: true);
  await captureStatic('shared', evidence);
  await captureStatic('pattern', evidence);
  await captureStatic('opacity', evidence);
  debugPrint('AUDIT_RASTER_READY ${evidence.path}');
  final load = await manifest('load');
  final images = await loadImages(load);
  runApp(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(platform: TargetPlatform.android),
      home: Scaffold(body: Center(child: LoadProbe(Scene(load), images))),
    ),
  );
}

class LoadProbe extends StatefulWidget {
  const LoadProbe(this.scene, this.images, {super.key});
  final Scene scene;
  final Map<String, ui.Image> images;
  @override
  State<LoadProbe> createState() => _LoadProbeState();
}

class _LoadProbeState extends State<LoadProbe> {
  late final Ticker ticker;
  late List<PartDraw> draws;
  final intervals = <double>[];
  final buildMs = <double>[];
  final rasterMs = <double>[];
  final totalMs = <double>[];
  final stages = <String, Object>{};
  Duration? last;
  Timer? timer;
  String stage = 'idle-before';
  int rendered = 0;
  Duration? firstResume;
  final resumeClock = Stopwatch();

  @override
  void initState() {
    super.initState();
    draws = widget.scene
        .evaluate(const SceneInput('sway', 0, 'blink', 'open'))
        .draws;
    ticker = Ticker(tick);
    SchedulerBinding.instance.addTimingsCallback(onTimings);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      debugPrint('AUDIT_STAGE idle-before');
      timer = Timer(
        const Duration(seconds: 6),
        () => play('warm', 5, playMeasured),
      );
    });
  }

  void playMeasured() => play('active', 55, () {
    debugPrint('AUDIT_STAGE idle-after');
    stage = 'idle-after';
    final before = rendered;
    timer = Timer(const Duration(seconds: 8), () {
      stages['pausedPaintTicks'] = rendered - before;
      play('resume', 10, () {
        stage = 'done';
        debugPrint('AUDIT_RESULT ${jsonEncode(stages)}');
      });
    });
  });

  void play(String name, int seconds, VoidCallback next) {
    stage = name;
    last = null;
    intervals.clear();
    buildMs.clear();
    rasterMs.clear();
    totalMs.clear();
    rendered = 0;
    debugPrint('AUDIT_STAGE $name');
    if (name == 'resume') resumeClock.start();
    ticker.start();
    final clock = Stopwatch()..start();
    timer = Timer(Duration(seconds: seconds), () {
      ticker.stop();
      if (name == 'active' || name == 'resume') {
        stages[name] = {
          'frames': rendered,
          'elapsedMs': clock.elapsedMicroseconds / 1000,
          if (name == 'resume')
            'firstTickMs': firstResume!.inMicroseconds / 1000,
          'intervals': summary(intervals),
          'uiBuild': summary(buildMs),
          'raster': summary(rasterMs),
          'totalSpan': summary(totalMs),
        };
      }
      next();
    });
  }

  Map<String, Object?> summary(List<double> values) {
    final sorted = [...values]..sort();
    double? p(double q) =>
        sorted.isEmpty ? null : sorted[(q * sorted.length).ceil() - 1];
    return {
      'count': sorted.length,
      'mean': sorted.isEmpty
          ? null
          : sorted.reduce((a, b) => a + b) / sorted.length,
      'p50': p(0.50),
      'p95': p(0.95),
      'p99': p(0.99),
    };
  }

  void onTimings(List<ui.FrameTiming> timings) {
    if (stage != 'active' && stage != 'resume') return;
    for (final timing in timings) {
      buildMs.add(timing.buildDuration.inMicroseconds / 1000);
      rasterMs.add(timing.rasterDuration.inMicroseconds / 1000);
      totalMs.add(timing.totalSpan.inMicroseconds / 1000);
    }
  }

  void tick(Duration elapsed) {
    if (stage == 'resume' && firstResume == null) {
      firstResume = resumeClock.elapsed;
      resumeClock.stop();
    }
    if (last != null) intervals.add((elapsed - last!).inMicroseconds / 1000);
    last = elapsed;
    rendered++;
    final ms = elapsed.inMicroseconds / 1000;
    final pose = SceneInput(
      'sway',
      8 * math.sin(ms / 420),
      'blink',
      (ms ~/ 500).isEven ? 'open' : 'closed',
    );
    setState(() => draws = widget.scene.evaluate(pose).draws);
  }

  @override
  void dispose() {
    timer?.cancel();
    SchedulerBinding.instance.removeTimingsCallback(onTimings);
    ticker.dispose();
    for (final image in widget.images.values) {
      image.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final side = 512 / View.of(context).devicePixelRatio;
    return SizedBox(
      width: side,
      height: side,
      child: RepaintBoundary(
        child: CustomPaint(
          painter: RigPainter(draws, widget.images, 1024, 1024, useMesh: true),
        ),
      ),
    );
  }
}
