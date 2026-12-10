import 'dart:convert';
import 'dart:io';

Map<String, dynamic> readObject(Uri uri) {
  return jsonDecode(File.fromUri(uri).readAsStringSync())
      as Map<String, dynamic>;
}

void require(bool condition, String message) {
  if (!condition) throw FormatException(message);
}

void main() {
  final fixture = Platform.script.resolve('../fixtures/phase1/');
  final character = readObject(fixture.resolve('character.json'));
  final vectors = readObject(fixture.resolve('vectors.json'));
  require(character['schemaVersion'] == 1, 'Unsupported character version');
  require(
    character['id'] == vectors['characterId'],
    'Vector character mismatch',
  );

  final assets = (character['assets'] as List).cast<Map<String, dynamic>>();
  final paths = RegExp(
    r'^assets/(?:[a-z0-9][a-z0-9_-]*/)*[a-z0-9][a-z0-9_-]*\.png$',
  );
  for (final asset in assets) {
    final path = asset['path'] as String;
    require(paths.hasMatch(path), 'Invalid fixture asset path');
    final bytes = File.fromUri(fixture.resolve(path)).readAsBytesSync();
    require(
      bytes.length == asset['byteLength'],
      'Fixture asset length mismatch',
    );
    require(
      bytes.length >= 8 &&
          bytes[0] == 137 &&
          bytes[1] == 80 &&
          bytes[2] == 78 &&
          bytes[3] == 71,
      'Fixture asset is not PNG',
    );
  }

  final ids = assets.map((asset) => asset['id']).toSet();
  final samples = (vectors['samples'] as List).cast<Map<String, dynamic>>();
  require(samples.length == 2, 'Expected two fixture samples');
  for (final sample in samples) {
    final expected = sample['expected'] as Map<String, dynamic>;
    require(
      ids.contains(expected['expressionAssetId']),
      'Unknown fixture texture',
    );
    require(
      (expected['meshVertices'] as List).length == 3,
      'Expected one fixture triangle',
    );
  }
  stdout.writeln('Dart read the four fixture textures and two shared samples.');
}
