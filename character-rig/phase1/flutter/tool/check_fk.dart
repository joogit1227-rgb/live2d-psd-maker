import 'dart:convert';
import 'dart:io';

import '../lib/scene.dart';

void main(List<String> args) {
  final data = jsonDecode(File(args.single).readAsStringSync()) as Json;
  final character = data['character'] as Json;
  final sizes = data['sizes'] as Json;
  final scene = Scene(character);
  _checkLimits(character);
  final poses = [<Json>[], scene.trialPose];
  stdout.write(
    jsonEncode([for (final pose in poses) _pose(scene, pose, sizes)]),
  );
}

void _checkLimits(Json character) {
  Json bone(String id, [String? parent]) => {
    'id': id,
    'parentId': parent,
    'x': 1,
    'y': 0,
    'rotationDeg': 0,
    'length': 1,
  };
  final chain = [
    for (var i = 0; i < 128; i++) bone('d$i', i == 0 ? null : 'd${i - 1}'),
  ];
  final full = [...chain, for (var i = 0; i < 384; i++) bone('r$i')];
  final skeleton = {...character, 'parts': <Json>[], 'trialPose': <Json>[]};
  if (!Scene({
    ...skeleton,
    'bones': full,
  }).evaluate(null).world.containsKey('d127')) {
    throw StateError('Dart did not evaluate the deepest permitted bone');
  }
  for (final invalid in [
    [...full, bone('extra')],
    [...chain, bone('extra', 'd127')],
    [bone('a', 'b'), bone('b', 'a')],
  ]) {
    try {
      Scene({...skeleton, 'bones': invalid});
    } on FormatException {
      continue;
    }
    throw StateError('Dart accepted an unsafe skeleton');
  }
}

List<(double, double)> _corners(List<dynamic> size) {
  final width = number(size[0]), height = number(size[1]);
  return [(0, 0), (width, 0), (width, height), (0, height)];
}

Json _pose(Scene scene, List<Json> pose, Json sizes) {
  final frame = scene.evaluate(null, pose);
  return {
    'bones': [
      for (final bone in objects(scene.character['bones']))
        [
          bone['id'],
          _point(frame.world[bone['id']]!.map(0, 0)),
          _point(frame.world[bone['id']]!.map(number(bone['length']), 0)),
        ],
    ],
    'parts': [
      for (final part in frame.draws)
        [
          part.id,
          part.opacity,
          for (final point in _corners(sizes[part.assetId] as List<dynamic>))
            _point(
              part.pose.map(point.$1 * part.scaleX, point.$2 * part.scaleY),
            ),
          _pivot(scene, part),
        ],
    ],
  };
}

List<double> _point(Point point) => [point.x, point.y];

List<double> _pivot(Scene scene, PartDraw draw) {
  final part = objects(
    scene.character['parts'],
  ).firstWhere((item) => item['id'] == draw.id);
  return _point(
    draw.pose.map(
      number(part['pivotX']) * draw.scaleX,
      number(part['pivotY']) * draw.scaleY,
    ),
  );
}
