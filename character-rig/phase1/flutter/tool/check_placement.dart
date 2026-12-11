import 'dart:convert';
import 'dart:io';

import '../lib/scene.dart';

void main(List<String> args) {
  final character = jsonDecode(File(args.single).readAsStringSync()) as Json;
  final scene = Scene(character);
  final frame = scene.evaluate();
  stdout.write(
    jsonEncode([
      for (final part in frame.draws)
        {
          'id': part.id,
          'opacity': part.opacity,
          'points': [
            for (final point in [(0.0, 0.0), (4.0, 6.0), (8.0, 8.0)])
              _imagePoint(part, point.$1, point.$2),
          ],
        },
    ]),
  );
  final unsupported = {
    ...character,
    'requiredFeatures': [...(character['requiredFeatures'] as List), 'unknown'],
  };
  try {
    Scene(unsupported);
  } on FormatException {
    return;
  }
  throw StateError('An unknown required feature was accepted');
}

List<double> _imagePoint(PartDraw part, double x, double y) {
  final point = part.pose.map(x * part.scaleX, y * part.scaleY);
  return [point.x, point.y];
}
