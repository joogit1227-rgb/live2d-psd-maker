import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

import 'scene.dart';

const _canvasColor = Color(0xfff4f5f8);
const _fixture = 'assets/fixture/';
const _staticPlacement = bool.fromEnvironment('RIG_STATIC_PLACEMENT');
const _fkBenchmark = bool.fromEnvironment('RIG_FK_BENCHMARK');

void main() => runApp(
  MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff244d91)),
      scaffoldBackgroundColor: const Color(0xffedf0f6),
    ),
    home: const Preview(),
  ),
);

class Preview extends StatefulWidget {
  const Preview({super.key});

  @override
  State<Preview> createState() => _PreviewState();
}

class _PreviewState extends State<Preview> {
  final _images = <String, ui.Image>{};
  final _meshShaders = <String, ui.ImageShader>{};
  late final Future<({Scene scene, List<Json> samples})> _fixtureData = _load();
  SceneInput? _input;
  String? _selectedBone;
  List<Json> _fkPose = [];
  bool _useMesh = true;
  Ticker? _benchmarkTicker;
  Timer? _benchmarkReport;
  TimingsCallback? _recordTimings;
  final _benchmarkEvaluations = <double>[];

  void _startBenchmark(Scene scene) {
    final bones = objects(scene.character['bones']);
    final timestamps = <int>[];
    final buildTimes = <double>[], rasterTimes = <double>[];
    final record = (List<ui.FrameTiming> timings) {
      timestamps.addAll(
        timings.map(
          (frame) => frame.timestampInMicroseconds(ui.FramePhase.vsyncStart),
        ),
      );
      for (final frame in timings) {
        buildTimes.add(frame.buildDuration.inMicroseconds / 1000);
        rasterTimes.add(frame.rasterDuration.inMicroseconds / 1000);
      }
    };
    _recordTimings = record;
    WidgetsBinding.instance.addTimingsCallback(record);
    _benchmarkTicker = Ticker((elapsed) {
      final seconds = elapsed.inMicroseconds / Duration.microsecondsPerSecond;
      if (seconds >= 8) {
        _benchmarkTicker?.stop();
        _benchmarkReport = Timer(const Duration(seconds: 1), () {
          timestamps.sort();
          final intervals = [
            for (var i = 6; i < timestamps.length; i++)
              if (timestamps[i] > timestamps[i - 1])
                (timestamps[i] - timestamps[i - 1]) / 1000,
          ];
          if (intervals.isEmpty) return;
          final total = intervals.reduce((a, b) => a + b);
          double percentile(List<double> values, double fraction) {
            if (values.isEmpty) return 0;
            values.sort();
            return values[(fraction * values.length).ceil() - 1];
          }

          debugPrint(
            'RIG_FK_BENCH ${jsonEncode({'bones': bones.length, 'parts': objects(scene.character['parts']).length, 'frames': intervals.length, 'fps': 1000 * intervals.length / total, 'p50Ms': percentile(intervals, .50), 'p95Ms': percentile(intervals, .95), 'p99Ms': percentile(intervals, .99), 'evaluationP95Ms': percentile(_benchmarkEvaluations, .95), 'buildP95Ms': percentile(buildTimes, .95), 'rasterP95Ms': percentile(rasterTimes, .95)})}',
          );
        });
        return;
      }
      setState(
        () => _fkPose = [
          for (final (index, bone) in bones.indexed)
            {
              'boneId': bone['id'],
              'rotationDeg': 15 * math.sin(seconds * 4 + index),
            },
        ],
      );
    })..start();
  }

  Future<({Scene scene, List<Json> samples})> _load() async {
    final character =
        jsonDecode(await rootBundle.loadString('${_fixture}character.json'))
            as Json;
    requireSupportedFeatures(character);
    final vectors = _staticPlacement
        ? null
        : jsonDecode(await rootBundle.loadString('${_fixture}vectors.json'))
              as Json;
    if (vectors != null && vectors['characterId'] != character['id']) {
      throw const FormatException('Incorrect preview fixture');
    }
    final samples = vectors == null ? <Json>[] : objects(vectors['samples']);
    for (final asset in objects(character['assets'])) {
      final data = await rootBundle.load(_fixture + (asset['path'] as String));
      if (data.lengthInBytes != asset['byteLength']) {
        throw const FormatException('Incorrect texture length');
      }
      final codec = await ui.instantiateImageCodec(
        data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
      );
      try {
        final frame = await codec.getNextFrame();
        if (!mounted) {
          frame.image.dispose();
          throw StateError('Preview closed');
        }
        _images[asset['id'] as String] = frame.image;
      } finally {
        codec.dispose();
      }
    }
    final scene = Scene(character);
    if (_fkBenchmark && scene.rigidFk) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _startBenchmark(scene);
      });
    }
    return (scene: scene, samples: samples);
  }

  @override
  void dispose() {
    _benchmarkTicker?.dispose();
    _benchmarkReport?.cancel();
    final record = _recordTimings;
    if (record != null) WidgetsBinding.instance.removeTimingsCallback(record);
    for (final shader in _meshShaders.values) {
      shader.dispose();
    }
    for (final image in _images.values) {
      image.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(_staticPlacement ? 'パーツの配置確認' : 'キャラクターの動き確認'),
      ),
      body: SafeArea(
        child: FutureBuilder(
          future: _fixtureData,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return const Center(child: Text('プレビューの素材を読み込めませんでした。'));
            }
            final data = snapshot.data;
            if (data == null)
              return const Center(child: CircularProgressIndicator());
            final input =
                _input ??
                (data.samples.isEmpty
                    ? null
                    : SceneInput.fromJson(data.samples.first['input'] as Json));
            final stopwatch = _benchmarkTicker?.isActive == true
                ? (Stopwatch()..start())
                : null;
            final frame = data.scene.evaluate(input, _fkPose);
            if (stopwatch != null) {
              _benchmarkEvaluations.add(stopwatch.elapsedMicroseconds / 1000);
            }
            final canvas = data.scene.character['canvas'] as Json;
            return ListView(
              padding: const EdgeInsets.all(20),
              children: [
                Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 512),
                    child: AspectRatio(
                      aspectRatio:
                          number(canvas['width']) / number(canvas['height']),
                      child: Semantics(
                        label: input == null ? '読み込んだパーツの配置' : '関節と表情のプレビュー',
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(12),
                          child: RepaintBoundary(
                            child: CustomPaint(
                              painter: RigPainter(
                                frame.draws,
                                _images,
                                number(canvas['width']),
                                number(canvas['height']),
                                useMesh: _useMesh,
                                meshShaders: _meshShaders,
                              ),
                              child: const SizedBox.expand(),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                if (data.scene.rigidFk) _rigControls(data.scene),
                if (input != null)
                  Card(
                    color: Colors.white,
                    margin: EdgeInsets.zero,
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '姿勢を選ぶ',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 8,
                            children: [
                              for (final sample in data.samples)
                                _preset(sample, input),
                            ],
                          ),
                          const SizedBox(height: 12),
                          Text('関節の角度 ${input.rotationDeg.round()}°'),
                          Slider(
                            min: 0,
                            max: 90,
                            divisions: 90,
                            value: input.rotationDeg,
                            semanticFormatterCallback: (value) =>
                                '${value.round()}度',
                            onChanged: (value) => setState(() {
                              _input = SceneInput(
                                input.boneId,
                                value,
                                input.expressionId,
                                input.variantId,
                              );
                            }),
                          ),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('目を閉じる'),
                            value: input.variantId == 'closed',
                            onChanged: (value) => setState(() {
                              _input = SceneInput(
                                input.boneId,
                                input.rotationDeg,
                                input.expressionId,
                                value ? 'closed' : 'open',
                              );
                            }),
                          ),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('メッシュで変形する'),
                            value: _useMesh,
                            onChanged: (value) =>
                                setState(() => _useMesh = value),
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _rigControls(Scene scene) {
    final bones = objects(scene.character['bones']);
    final id = _selectedBone ?? bones.first['id'] as String;
    final angle =
        _fkPose
            .where((item) => item['boneId'] == id)
            .map((item) => number(item['rotationDeg']))
            .firstOrNull ??
        0;
    final shown = (angle + 180) % 360 - 180;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text('ボーンの動き確認'),
        Wrap(
          spacing: 8,
          children: [
            OutlinedButton(
              onPressed: () => setState(() => _fkPose = []),
              child: const Text('初期姿勢'),
            ),
            OutlinedButton(
              onPressed: () => setState(
                () =>
                    _fkPose = scene.trialPose.map((item) => {...item}).toList(),
              ),
              child: const Text('試験ポーズ'),
            ),
          ],
        ),
        DropdownButton<String>(
          value: id,
          items: [
            for (final (index, bone) in bones.indexed)
              DropdownMenuItem(
                value: bone['id'] as String,
                child: Text(
                  bone['roleId'] as String? ?? 'ボーン ' + (index + 1).toString(),
                ),
              ),
          ],
          onChanged: (value) => setState(() => _selectedBone = value),
        ),
        Text('試験角度 ' + shown.round().toString() + '°'),
        Slider(
          min: -180,
          max: 180,
          divisions: 360,
          value: shown.toDouble(),
          onChanged: (value) => setState(() {
            final previous = _fkPose
                .where((item) => item['boneId'] == id)
                .firstOrNull;
            _fkPose = [
              ..._fkPose.where((item) => item['boneId'] != id),
              {...?previous, 'boneId': id, 'rotationDeg': value},
            ];
          }),
        ),
        OutlinedButton(
          onPressed: () => setState(
            () => _fkPose = _fkPose
                .where((item) => item['boneId'] != id)
                .toList(),
          ),
          child: const Text('選択ボーンを戻す'),
        ),
      ],
    );
  }

  Widget _preset(Json sample, SceneInput current) {
    final input = SceneInput.fromJson(sample['input'] as Json);
    return ChoiceChip(
      label: Text('${sample['timeMs']} ms'),
      selected:
          current.rotationDeg == input.rotationDeg &&
          current.variantId == input.variantId,
      onSelected: (_) => setState(() => _input = input),
    );
  }
}

class RigPainter extends CustomPainter {
  RigPainter(
    this.draws,
    this.images,
    this.width,
    this.height, {
    required this.useMesh,
    this.meshShaders,
  });

  final List<PartDraw> draws;
  final Map<String, ui.Image> images;
  final Map<String, ui.ImageShader>? meshShaders;
  final double width;
  final double height;
  final bool useMesh;
  static final _identity = Float64List(16)
    ..[0] = 1
    ..[5] = 1
    ..[10] = 1
    ..[15] = 1;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawColor(_canvasColor, BlendMode.src);
    canvas.save();
    canvas.scale(size.width / width, size.height / height);
    for (final part in draws) {
      final image = images[part.assetId]!;
      final mesh = useMesh ? part.mesh : null;
      if (mesh == null) {
        canvas.save();
        canvas.translate(part.pose.x, part.pose.y);
        canvas.rotate(part.pose.angle);
        canvas.scale(part.scaleX, part.scaleY);
        canvas.drawImage(
          image,
          Offset.zero,
          Paint()
            ..color = Color.fromRGBO(255, 255, 255, part.opacity)
            ..filterQuality = FilterQuality.none,
        );
        canvas.restore();
        continue;
      }
      final vertices = Float32List(mesh.positions.length * 2);
      final textureCoordinates = Float32List(vertices.length);
      var left = double.infinity, top = double.infinity;
      var right = double.negativeInfinity, bottom = double.negativeInfinity;
      for (final (i, point) in mesh.positions.indexed) {
        vertices[i * 2] = point.x;
        vertices[i * 2 + 1] = point.y;
        textureCoordinates[i * 2] = mesh.uvs[i].x * image.width;
        textureCoordinates[i * 2 + 1] = mesh.uvs[i].y * image.height;
        left = math.min(left, point.x);
        right = math.max(right, point.x);
        top = math.min(top, point.y);
        bottom = math.max(bottom, point.y);
      }
      if (part.opacity < 1) {
        canvas.saveLayer(
          Rect.fromLTRB(left, top, right, bottom).inflate(1),
          Paint()..color = Color.fromRGBO(255, 255, 255, part.opacity),
        );
      }
      ui.ImageShader createShader() => ui.ImageShader(
        image,
        TileMode.clamp,
        TileMode.clamp,
        _identity,
        filterQuality: FilterQuality.none,
      );
      final shader =
          meshShaders?.putIfAbsent(part.assetId, createShader) ??
          createShader();
      canvas.drawVertices(
        ui.Vertices.raw(
          ui.VertexMode.triangles,
          vertices,
          textureCoordinates: textureCoordinates,
          indices: Uint16List.fromList(mesh.indices),
        ),
        BlendMode.srcOver,
        Paint()..shader = shader,
      );
      if (meshShaders == null) shader.dispose();
      if (part.opacity < 1) canvas.restore();
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(RigPainter oldDelegate) =>
      !identical(draws, oldDelegate.draws) || useMesh != oldDelegate.useMesh;
}
