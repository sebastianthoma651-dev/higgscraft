"""Single source of truth for the built-in presets.

Every preset is a prompt modifier for LTX 2.5 written the way the LTX-2.5 prompting guide asks for:
present tense, chronological prose, camera + sound described as sentences.

  lead  - placed BEFORE the user's own scene text (style / framing setup)
  tail  - placed AFTER the user's own scene text (camera move, effect, sound)
  scene - a complete example scene; lead + scene + tail becomes the ready-to-use example prompt
          that fills the prompt box when no text has been typed yet ("Beispiel-Prompt").

A preset never changes aspect ratio, resolution or clip length - those stay whatever the user picked.
"""

P = [
    # category, id, title, subtitle, badge, lead, scene, tail, hero
    # ------------------------------------------------------------------ Effekte
    dict(category="Effekte", id="explosion", title="Explosion", subtitle="Alles explodiert in Feuer und Rauch", badge="TOP", lead="",
         scene="A silver sports car is parked on an empty desert highway at sunset, heat shimmer rising above the asphalt.",
         tail="Suddenly a massive explosion erupts right behind the car: a huge orange fireball rises into the sky, debris, dust and sparks fly outward, and the shockwave makes the camera shake. A deafening blast roars, then fire crackles and debris rains down, no music.",
         hero=True),
    dict(category="Effekte", id="disintegration", title="Zerfall", subtitle="Das Motiv löst sich in glühende Partikel auf", badge="NEU", lead="",
         scene="A marble statue of a lion stands on a pedestal in a dark museum hall, lit by a single spotlight.",
         tail="The statue slowly disintegrates into thousands of glowing particles and embers that drift away on the wind, until almost nothing is left on the pedestal. A soft humming whisper fills the hall and fine dust patters onto the stone floor, no music.",
         hero=False),
    dict(category="Effekte", id="levitation", title="Levitation", subtitle="Das Motiv schwebt schwerelos nach oben", badge="TOP", lead="",
         scene="A young woman in a long white dress stands in a sunlit forest clearing, dappled light on the mossy ground.",
         tail="She slowly rises and levitates into the air, floating weightlessly upward while her hair, her dress and small leaves around her drift upward too. Wind moves through the leaves and a low airy shimmer swells, no music.",
         hero=False),
    dict(category="Effekte", id="time-freeze", title="Zeitstopp", subtitle="Die Zeit friert ein, nur die Kamera bewegt sich", badge="TOP", lead="",
         scene="A busy city street at rush hour, pedestrians mid-step and a red double-decker bus close behind them.",
         tail="Time freezes completely: every raindrop, leaf and speck of dust hangs motionless in mid-air while only the camera keeps gliding slowly around the frozen people. All sound drops away into a muffled hum and then near silence, no music.",
         hero=True),
    dict(category="Effekte", id="giant-product", title="Riesenprodukt", subtitle="Das Produkt wird groß wie ein Hochhaus", badge="NEU",
         lead="A low-angle shot looking up from street level. ",
         scene="A glass bottle of orange soda stands between tall buildings on a sunny city avenue, its label catching the sunlight.",
         tail="The bottle is colossal, towering like a skyscraper in the middle of the avenue, while tiny people and cars move far below at its base. City traffic hums in the distance, faint car horns and a deep rumbling resonance, no music.",
         hero=False),
    dict(category="Effekte", id="portal", title="Portal", subtitle="Ein leuchtendes Portal öffnet sich", badge="TOP", lead="",
         scene="A misty forest clearing at dawn, a cloaked figure standing still among the ferns.",
         tail="A glowing circular portal of swirling light and particles opens in mid-air in front of the figure and slowly expands, casting cold blue-white light over the trees and the ground. A rising ethereal hum builds while wind moves through the forest, no music.",
         hero=True),
    dict(category="Effekte", id="weather-rain", title="Wetterwechsel", subtitle="Sonne wird zum Gewitter", badge="NEU", lead="",
         scene="A couple stands on a wooden pier by a calm lake in summer.",
         tail="The weather turns within seconds: the bright sunshine disappears behind dark storm clouds, heavy rain pours down and a lightning flash lights up the sky, followed by a rolling thunderclap. A loud thunderclap rolls over the water and rain patters on the planks, no music.",
         hero=False),
    dict(category="Effekte", id="morph", title="Verwandlung", subtitle="Eine nahtlose Verwandlung", badge=None, lead="",
         scene="A butterfly rests on an open hand in a sunny meadow.",
         tail="In one smooth seamless transformation the butterfly slowly changes into an origami paper bird: its wings fold into sharp paper creases, glowing particles trail off, and the paper bird flutters up and flies away. A gentle paper rustle and soft wing flutters fade into the meadow wind, no music.",
         hero=False),
    dict(category="Effekte", id="timelapse", title="Zeitraffer", subtitle="Alles beschleunigt sich rasant", badge=None, lead="",
         scene="A single red rose stands in dark soil on a wooden table.",
         tail="Extreme time-lapse: everything speeds up, the rose rises and blooms in fast motion within seconds while clouds race across the window behind it. A fast ticking clock and sped-up rustling sounds carry the rush, no music.",
         hero=False),
    dict(category="Effekte", id="energy", title="Energie", subtitle="Elektrische Energie lädt sich auf", badge="NEU", lead="",
         scene="A warrior in dark armor stands on a rooftop in the rain at night, fists clenched.",
         tail="Glowing blue energy charges up and spirals around the warrior, electric arcs crackle across the armor, loose strands of hair lift upward, and at the end a bright burst of light flashes outward. Electric crackling and a rising whine build to a thunderous burst, no music.",
         hero=False),

    # ------------------------------------------------------------------ Kamerabewegungen
    dict(category="Kamerabewegungen", id="push-in", title="Push-in", subtitle="Langsame Fahrt auf das Motiv zu", badge=None, lead="",
         scene="A vintage red motorcycle is parked in a narrow rain-soaked alley at dusk, warm light glowing in the windows and reflecting on the wet cobblestones.",
         tail="The camera slowly pushes in toward the motorcycle, moving steadily closer until it fills the frame. Rain drips from the gutters, a distant city hums, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="orbit", title="Orbit", subtitle="Die Kamera umkreist das Motiv", badge="TOP", lead="",
         scene="A glass perfume bottle stands on a pale marble pedestal in a bright studio, soft shadows falling across the floor.",
         tail="The camera slowly orbits around the bottle in a smooth wide arc, revealing it from every side while the light glides over the glass. Quiet studio room tone, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="drone", title="Drohnenflug", subtitle="Ruhiger Vorwärtsflug über die Landschaft", badge=None, lead="",
         scene="Dramatic coastal cliffs at sunrise, golden light spilling over the sea while waves crash against the rocks far below.",
         tail="The camera glides smoothly forward and upward like a drone, flying out over the cliffs and revealing more and more of the coastline. Ocean waves rumble below, gulls call in the distance, a soft wind blows, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="crash-zoom", title="Crash-Zoom", subtitle="Rasanter Zoom mitten ins Motiv", badge="NEU", lead="",
         scene="A tabby cat sits on a windowsill looking out at a rainy street, drops running down the glass.",
         tail="The camera suddenly crash-zooms at high speed straight toward the cat's face, ending in an extreme close-up of its eyes. Rain patters on the window and a low whoosh hits as the zoom lands, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="dolly-zoom", title="Dolly-Zoom", subtitle="Vertigo-Effekt: Der Hintergrund dehnt sich", badge=None, lead="",
         scene="A woman in a red coat stands at the end of a long hotel corridor with red carpet and doors on both sides.",
         tail="The camera moves backward while zooming in at the same time, so the woman stays the same size while the corridor stretches and warps away behind her, a vertigo effect. A low tense drone tone hums, faint footsteps echo, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="crane-up", title="Kranfahrt", subtitle="Die Kamera steigt hoch über die Szene", badge=None, lead="",
         scene="A lone hiker with a backpack stands on a mountain peak at sunrise above a sea of clouds.",
         tail="The camera rises smoothly up into the air like a crane, lifting from the hiker until it looks down over the vast mountain range and the clouds below. Wind gusts over the summit, distant birds call, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="handheld", title="Handkamera", subtitle="Roh und wackelig wie ein Dokumentarfilm", badge=None, lead="",
         scene="A street food vendor stirs a steaming pan of noodles at a busy night market in the rain, neon signs glowing behind him.",
         tail="The camera is handheld, raw and shaky, with small natural bumps and breathing movements, staying close to the vendor as he works. Oil sizzles, people chatter, rain falls on the awning, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="hero-dolly", title="Heldenfahrt", subtitle="Tiefe Kamerafahrt auf Bodenhöhe", badge=None, lead="",
         scene="A futuristic motorcycle races down a neon-lit tunnel, light strips streaking past.",
         tail="A low-angle tracking shot slides smoothly alongside the motorcycle just above the ground, keeping pace with the rider. The engine roars and wind whooshes past, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="pull-out", title="Rückwärtsfahrt", subtitle="Die Kamera zieht sich langsam vom Motiv zurück", badge="NEU", lead="",
         scene="A small campfire burns in front of a tent on a forest clearing at night, a lone camper sitting beside it wrapped in a blanket.",
         tail="The camera slowly pulls back and away from the camper, revealing more and more of the clearing and the dark forest until the whole camp is visible. Fire crackles, crickets chirp in the dark, no music.",
         hero=False),
    dict(category="Kamerabewegungen", id="pan-follow", title="Schwenk", subtitle="Die Kamera schwenkt dem Motiv hinterher", badge=None, lead="",
         scene="A cyclist in a yellow jacket rides along a narrow road through green hills in the morning light.",
         tail="The camera pans smoothly from left to right, following the cyclist and keeping the rider in frame the whole time. Bicycle tires hum on the asphalt, birds sing in the hedges, no music.",
         hero=False),

    # ------------------------------------------------------------------ Stile
    dict(category="Stile", id="golden-hour", title="Goldene Stunde", subtitle="Warmes Gegenlicht und lange Schatten", badge=None,
         lead="Warm golden hour sunlight from low behind the subject, long soft shadows, a gentle lens flare and glowing dust in the air. ",
         scene="A young woman in a light linen dress walks through a golden wheat field, the wind moving the stalks in waves.",
         tail="Wind rustles through the wheat, no music.",
         hero=False),
    dict(category="Stile", id="neon-night", title="Neon bei Nacht", subtitle="Pinkes und türkises Neon auf nasser Straße", badge="TOP",
         lead="Night scene lit by vivid pink and cyan neon signs, wet asphalt reflecting the glowing colors, light haze in the air. ",
         scene="A lone man in a long coat walks down a narrow alley in a big city, steam rising from street vents.",
         tail="Distant traffic hums, footsteps splash on wet ground, a low synth drone lingers, no other music.",
         hero=False),
    dict(category="Stile", id="anime", title="Anime", subtitle="Handgezeichneter Cel-Look, leuchtende Farben", badge="TOP",
         lead="In vibrant hand-drawn Japanese anime style with bold cel-shaded colors, clean dynamic lines and painted backgrounds. ",
         scene="A girl with a red scarf runs across rooftops at sunset in a small Japanese town, her scarf streaming behind her.",
         tail="Soft orchestral music plays while wind rushes and quick footsteps drum on the roof tiles.",
         hero=True),
    dict(category="Stile", id="noir", title="Film Noir", subtitle="Schwarzweiß, harte Schatten, 1940er", badge=None,
         lead="In classic 1940s film noir look: black and white, harsh contrast, deep shadows, stripes of light from venetian blinds and drifting smoke. ",
         scene="A detective in a trench coat and fedora stands under a flickering street lamp in a rainy alley.",
         tail="Rain drips onto the pavement, a lonely muted trumpet plays in the distance, no other music.",
         hero=False),
    dict(category="Stile", id="retro-8mm", title="Retro 8 mm", subtitle="Vintage-Filmkorn und Lichtlecks", badge="NEU",
         lead="Vintage 8mm home movie look: warm faded colors, heavy film grain, flickering exposure and light leaks. ",
         scene="Children run down a sunny beach toward the ocean in the 1970s, a striped beach ball bouncing along.",
         tail="A projector rattles, muffled surf and laughing children sound thin and scratchy, no music.",
         hero=False),
    dict(category="Stile", id="watercolor", title="Aquarell", subtitle="Weiche Farbverläufe auf Papier", badge=None,
         lead="Soft watercolor painting style: color washes bleeding into textured paper, delicate ink outlines and gentle gradients. ",
         scene="A small wooden boat drifts along a quiet canal under falling pink flower petals.",
         tail="Water laps gently against the boat and petals whisper down through the air, no music.",
         hero=False),
    dict(category="Stile", id="cyberpunk", title="Cyberpunk", subtitle="Megacity mit Hologrammen", badge="NEU",
         lead="Gritty cyberpunk megacity at night, giant holographic billboards, flying vehicles, rain and neon haze. ",
         scene="A woman with a cybernetic arm stands on a rooftop overlooking the endless city, her coat flapping in the wind.",
         tail="Flying cars whoosh past, distant sirens wail below, a low synth drone hums, no other music.",
         hero=False),
]

RECIPE = "ltx-2.5-distilled"
PREVIEW_ASPECT = "9:16"
PREVIEW_RESOLUTION = "480p"
PREVIEW_DURATION = 3
HERO_ASPECT = "16:9"
HERO_RESOLUTION = "720p"
