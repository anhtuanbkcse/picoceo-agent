import 'models.dart';

/// Built-in sample agents used in Demo mode (device not paired).
final demoCafeReception = AgentConfig(
  id: 'demo-reception',
  name: 'Mai',
  kind: 'reception',
  companyName: 'Lantern Café & Cowork',
  reportsTo: 'Customer Support',
  persona: 'Warm, concise and upbeat. Speaks like a friendly host. Uses short sentences.',
  greeting: 'Hi, welcome to Lantern Café & Cowork! I\'m Mai. How can I help you today?',
  knowledge: '''
Lantern Café & Cowork, 12 Harbor Street, District 1.
Opening hours: Monday to Friday 7:00–21:00, Saturday and Sunday 8:00–22:00.
Wi-Fi: network "Lantern-Guest", password is printed on your receipt.
Coworking day pass: 120,000 VND, includes one drink. Meeting room (6 people): 200,000 VND per hour, book at the counter.
Parking: free motorbike parking in the basement; no car parking.
Pets: small dogs are welcome on the terrace only.
Events: Friday 18:30 open-mic night. Private events: contact the manager, Linh.
Staff: Linh (manager), Bao (barista lead).
''',
  menu: const [],
  language: 'en-US',
  privacy: 'prefer_on_device',
  face: const AgentFace(style: 'friendly', color: 0xFF2DD4BF, image: ''),
);

final demoRestaurantOrders = AgentConfig(
  id: 'demo-orders',
  name: 'Kai',
  kind: 'orders',
  companyName: 'Saigon Street Kitchen',
  reportsTo: 'Kitchen',
  persona: 'Fast, polite, and accurate. Confirms quantities. Never upsells aggressively.',
  greeting: 'Hello! I\'m Kai from Saigon Street Kitchen. What would you like to order?',
  knowledge: '''
Saigon Street Kitchen. Open daily 10:00–22:00. Dine-in and takeaway.
All noodle soups can be made with rice noodles or glass noodles. Spice level on request.
Vegetarian options: Tofu Banh Mi, Veggie Spring Rolls, Morning Glory.
Kitchen closes 30 minutes before closing time.
''',
  menu: const [
    MenuItem(name: 'Pho Bo', price: '65,000 VND', desc: 'Beef noodle soup'),
    MenuItem(name: 'Bun Cha', price: '70,000 VND', desc: 'Grilled pork with noodles and herbs'),
    MenuItem(name: 'Banh Mi Thit', price: '35,000 VND', desc: 'Pork baguette sandwich'),
    MenuItem(name: 'Tofu Banh Mi', price: '32,000 VND', desc: 'Vegetarian baguette sandwich'),
    MenuItem(name: 'Veggie Spring Rolls', price: '45,000 VND', desc: 'Fresh rolls, peanut sauce'),
    MenuItem(name: 'Morning Glory', price: '40,000 VND', desc: 'Stir-fried with garlic'),
    MenuItem(name: 'Iced Coffee', price: '25,000 VND', desc: 'Ca phe sua da'),
    MenuItem(name: 'Lime Juice', price: '20,000 VND'),
  ],
  language: 'en-US',
  privacy: 'prefer_on_device',
  face: const AgentFace(style: 'robot', color: 0xFFF59E0B, image: ''),
);

final demoConfigs = [demoCafeReception, demoRestaurantOrders];
