// Types from docs/PROTOCOL.md (v1). Keep field names identical to the wire format.

class MenuItem {
  final String name;
  final String price;
  final String? desc;

  const MenuItem({required this.name, required this.price, this.desc});

  factory MenuItem.fromJson(Map<String, dynamic> j) => MenuItem(
        name: (j['name'] ?? '').toString(),
        price: (j['price'] ?? '').toString(),
        desc: j['desc']?.toString(),
      );

  Map<String, dynamic> toJson() => {
        'name': name,
        'price': price,
        if (desc != null && desc!.isNotEmpty) 'desc': desc,
      };
}

enum AgentKind { reception, secretary, orders, unknown }

AgentKind parseKind(String? s) => switch (s) {
      'reception' => AgentKind.reception,
      'secretary' => AgentKind.secretary,
      'orders' => AgentKind.orders,
      _ => AgentKind.unknown,
    };

class AgentConfig {
  final String id;
  final String name;
  final String kind; // raw wire value
  final String companyName;
  final String reportsTo;
  final String persona;
  final String greeting;
  final String knowledge;
  final List<MenuItem> menu;
  final String language;
  final String privacy; // "on_device_only" | "prefer_on_device"
  final AgentFace face; // how it looks in voice mode, set by the company

  const AgentConfig({
    required this.id,
    required this.name,
    required this.kind,
    required this.companyName,
    required this.reportsTo,
    required this.persona,
    required this.greeting,
    required this.knowledge,
    required this.menu,
    required this.language,
    required this.privacy,
    this.face = AgentFace.fallback,
  });

  AgentKind get agentKind => parseKind(kind);
  bool get onDeviceOnly => privacy == 'on_device_only';

  factory AgentConfig.fromJson(Map<String, dynamic> j) {
    final company = j['company'];
    final menu = j['menu'];
    return AgentConfig(
      id: (j['id'] ?? '').toString(),
      name: (j['name'] ?? 'Agent').toString(),
      kind: (j['kind'] ?? 'reception').toString(),
      companyName: company is Map ? (company['name'] ?? '').toString() : '',
      reportsTo: (j['reports_to'] ?? '').toString(),
      persona: (j['persona'] ?? '').toString(),
      greeting: (j['greeting'] ?? '').toString(),
      knowledge: (j['knowledge'] ?? '').toString(),
      menu: menu is List
          ? menu
              .whereType<Map>()
              .map((m) => MenuItem.fromJson(m.cast<String, dynamic>()))
              .toList()
          : const [],
      language: (j['language'] ?? 'en-US').toString(),
      privacy: (j['privacy'] ?? 'prefer_on_device').toString(),
      face: AgentFace.fromJson(j['face']),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'kind': kind,
        'company': {'name': companyName},
        'reports_to': reportsTo,
        'persona': persona,
        'greeting': greeting,
        'knowledge': knowledge,
        'menu': menu.map((m) => m.toJson()).toList(),
        'language': language,
        'privacy': privacy,
        'face': face.toJson(),
      };
}

/// Event kinds: lead | order | minutes | visit | handoff | note
class AgentEvent {
  final String id;
  final String kind;
  final String session;
  final String text;
  final Map<String, dynamic>? data;
  final String at;
  final String? inference; // "on_device" | "in_cloud"

  const AgentEvent({
    required this.id,
    required this.kind,
    required this.session,
    required this.text,
    this.data,
    required this.at,
    this.inference,
  });

  factory AgentEvent.fromJson(Map<String, dynamic> j) => AgentEvent(
        id: j['id'].toString(),
        kind: j['kind'].toString(),
        session: (j['session'] ?? '').toString(),
        text: (j['text'] ?? '').toString(),
        data: (j['data'] as Map?)?.cast<String, dynamic>(),
        at: (j['at'] ?? '').toString(),
        inference: j['inference']?.toString(),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'kind': kind,
        'session': session,
        'text': text,
        if (data != null) 'data': data,
        'at': at,
        if (inference != null) 'inference': inference,
      };
}

class InboxItem {
  final int seq;
  final String kind; // reply | task
  final String? session;
  final String text;
  final String at;

  const InboxItem({
    required this.seq,
    required this.kind,
    this.session,
    required this.text,
    required this.at,
  });

  factory InboxItem.fromJson(Map<String, dynamic> j) => InboxItem(
        seq: (j['seq'] as num?)?.toInt() ?? 0,
        kind: (j['kind'] ?? 'task').toString(),
        session: j['session']?.toString(),
        text: (j['text'] ?? '').toString(),
        at: (j['at'] ?? '').toString(),
      );
}

String nowRfc3339() => DateTime.now().toUtc().toIso8601String();

/// The agent's face in voice mode, chosen by the company in the PicoCEO
/// console. Normalized defensively: a bad face never breaks the device.
/// Mirrors web/lib/face.js.
class AgentFace {
  static const styles = ['friendly', 'orb', 'robot', 'minimal', 'photo'];
  static const fallback = AgentFace(style: 'friendly', color: 0xFF2DD4BF, image: '');

  final String style;
  final int color; // ARGB
  final String image; // photo style only: data:image/...;base64 or https URL

  const AgentFace({required this.style, required this.color, required this.image});

  static final _hex = RegExp(r'^#[0-9a-fA-F]{6}$');
  static final _dataImg = RegExp(r'^data:image/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$');

  factory AgentFace.fromJson(Object? j) {
    final m = j is Map ? j : const {};
    var style = (m['style'] ?? '').toString().trim().toLowerCase();
    if (!styles.contains(style)) style = fallback.style;
    final hex = (m['color'] ?? '').toString().trim();
    final color = _hex.hasMatch(hex) ? 0xFF000000 | int.parse(hex.substring(1), radix: 16) : fallback.color;
    var image = (m['image'] ?? '').toString().trim();
    if (!(_dataImg.hasMatch(image) || RegExp(r'^https://\S+$').hasMatch(image))) image = '';
    if (style == 'photo' && image.isEmpty) style = fallback.style;
    if (style != 'photo') image = '';
    return AgentFace(style: style, color: color, image: image);
  }

  String get hex => '#${(color & 0xFFFFFF).toRadixString(16).padLeft(6, '0')}';

  Map<String, dynamic> toJson() => {'style': style, 'color': hex, if (image.isNotEmpty) 'image': image};

  @override
  bool operator ==(Object other) => other is AgentFace && other.style == style && other.color == color && other.image == image;
  @override
  int get hashCode => Object.hash(style, color, image);
}

/// Mouth openness (0..1) per character of a reply: open on vowels, half on
/// consonants, shut on pauses. Drives the face while the agent speaks.
List<double> mouthTrack(String text) {
  final out = <double>[];
  final vowels = RegExp(r'[aeiouyàáâãäåæèéêëìíîïòóôõöùúûüăâêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]');
  final letters = RegExp(r'[a-zđ0-9]');
  final pauses = RegExp(r'[.,!?;:—-]');
  for (var i = 0; i < text.length; i++) {
    final ch = text[i].toLowerCase();
    if (vowels.hasMatch(ch)) {
      out.add(0.85 + ((i * 7) % 3) * 0.05);
    } else if (letters.hasMatch(ch)) {
      out.add(0.35 + ((i * 5) % 4) * 0.05);
    } else if (pauses.hasMatch(ch)) {
      out..add(0)..add(0);
    } else {
      out.add(0.05);
    }
  }
  return out.isEmpty ? const [0] : out;
}
