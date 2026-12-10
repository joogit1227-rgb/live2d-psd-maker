import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import '../lib/scene.dart';

void check(bool condition, String message) {
  if (!condition) throw StateError(message);
}

void near(Point actual, List expected) {
  final dx = actual.x - number(expected[0]);
  final dy = actual.y - number(expected[1]);
  check(
    math.sqrt(dx * dx + dy * dy) < 1e-8,
    'Unexpected point: $actual, expected $expected',
  );
}

void main() {
  final fixture = Platform.script.resolve('../../../fixtures/phase1/');
  Json read(String name) =>
      jsonDecode(File.fromUri(fixture.resolve(name)).readAsStringSync())
          as Json;
  final character = read('character.json');
  final vectors = read('vectors.json');
  check(vectors['characterId'] == character['id'], 'Wrong fixture');
  final scene = Scene(character);
  final samples = objects(vectors['samples']);
  check(samples.length == 2, 'Wrong sample count');
  for (final sample in samples) {
    final input = SceneInput.fromJson(sample['input'] as Json);
    final expected = sample['expected'] as Json;
    final frame = scene.evaluate(input);
    check(
      frame.draws.map((part) => part.id).join(',') ==
          (vectors['drawOrder'] as List).join(','),
      'Draw order',
    );
    final bone = frame.world[input.boneId]!;
    near((x: bone.x, y: bone.y), expected['boneOrigin'] as List);
    final part = frame.draws.singleWhere((part) => part.mesh != null);
    near(part.pose.map(8, 0), expected['rigidPoint'] as List);
    final mesh = part.mesh!;
    final expectedPositions = expected['meshVertices'] as List;
    for (var i = 0; i < expectedPositions.length; i++) {
      near(mesh.positions[i], expectedPositions[i] as List);
    }
    check(mesh.indices.join(',') == '0,1,2', 'Triangle indices');
    check(
      frame.draws.singleWhere((part) => part.id == 'eye').assetId ==
          expected['expressionAssetId'],
      'Expression texture',
    );
  }
  final moved = scene.evaluate(const SceneInput('root', 90, 'blink', 'open'));
  final hinge = moved.world['hinge']!;
  near((x: hinge.x, y: hinge.y), [32, 36]);
  final vertices = moved.draws
      .singleWhere((part) => part.mesh != null)
      .mesh!
      .positions;
  near(vertices[0], [32, 36]);
  near(vertices[1], [32, 44]);
  near(vertices[2], [24, 36]);
  stdout.writeln('Dart scene: both shared samples and parent rotation passed.');
}
