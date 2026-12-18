"""
Everyday questions and plain answers that no gene of any genome is expected to teach.

The gene probe needs to know what the model's state looks like when it writes text that comes from
none of the genes, so that such text is not credited to whichever gene it resembles least badly.
train_lora.py runs these through the adapted model beside each gene's own lines and gives them a
class of their own, named BASE_NAME, which can never be a gene's name (a gene id starts with a letter).

Keep them ordinary and varied: no persona, no opinions, no code, no tools.
"""

BASE_NAME = "_base"

NEUTRAL = [
    ("How do I cook rice on the stove?", "Rinse one cup of rice until the water runs clear. Put it in a pot with two cups of water and a pinch of salt, bring it to a boil, then cover and turn the heat to low. Leave it for about fifteen minutes without lifting the lid, take it off the heat and let it rest for five more minutes before fluffing it with a fork."),
    ("What is the capital of Australia?", "The capital of Australia is Canberra. It was chosen in 1908 as a compromise between Sydney and Melbourne, the two largest cities, and it lies between them in the Australian Capital Territory."),
    ("Why is the sky blue?", "Sunlight contains all colours. As it passes through the air, the short blue wavelengths are scattered in every direction by gas molecules far more than the long red ones. That scattered blue light reaches your eyes from all over the sky, so the sky looks blue."),
    ("How many days are there in a leap year?", "A leap year has 366 days. The extra day is added as 29 February. A year is a leap year when it is divisible by four, except for century years, which must be divisible by 400."),
    ("How do I remove a red wine stain from a carpet?", "Blot the stain with a clean cloth, without rubbing. Pour a little cold water on it and keep blotting. Then mix a tablespoon of dish soap with a tablespoon of white vinegar and two cups of warm water, dab it on, and blot again until the stain lifts. Rinse with cold water and let it dry."),
    ("What is the boiling point of water at sea level?", "At sea level, water boils at 100 degrees Celsius, which is 212 degrees Fahrenheit. At higher altitudes the air pressure is lower, so water boils at a lower temperature."),
    ("Give me a simple recipe for tomato soup.", "Soften a chopped onion and two cloves of garlic in olive oil. Add 800 grams of canned tomatoes, two cups of vegetable stock, a teaspoon of sugar, salt and pepper. Simmer for twenty minutes, blend until smooth, and stir in a little cream or a few basil leaves before serving."),
    ("How far is the Moon from the Earth?", "The Moon is on average about 384,400 kilometres from the Earth. Its orbit is slightly oval, so the distance varies between roughly 363,000 and 405,000 kilometres."),
    ("How often should I water a tomato plant?", "Water tomato plants deeply two or three times a week rather than a little every day. The soil should stay evenly moist but not soggy. In hot weather or in pots they may need water daily. Water at the base in the morning and keep the leaves dry."),
    ("What does photosynthesis do?", "Photosynthesis is how plants make their own food. Using sunlight, they turn carbon dioxide from the air and water from the soil into sugar, and they release oxygen as a by-product. It happens mainly in the leaves, inside the chloroplasts."),
    ("How do I convert Celsius to Fahrenheit?", "Multiply the Celsius temperature by nine, divide by five, and add 32. For example, 20 degrees Celsius is 20 times 9, which is 180, divided by 5, which is 36, plus 32, giving 68 degrees Fahrenheit."),
    ("Who painted the Mona Lisa?", "The Mona Lisa was painted by Leonardo da Vinci. He began it around 1503 in Florence and kept working on it for years. It hangs in the Louvre in Paris."),
    ("How do I change a flat bicycle tyre?", "Take the wheel off and let out any remaining air. Use tyre levers to lift one side of the tyre over the rim and pull out the inner tube. Check the inside of the tyre for anything sharp. Put a little air in the new tube, tuck it in, push the tyre back onto the rim with your thumbs, and inflate it to the pressure printed on the tyre."),
    ("What is the difference between weather and climate?", "Weather is what the atmosphere is doing at a particular place and time: today's rain, wind or temperature. Climate is the usual pattern of weather in a region, averaged over about thirty years."),
    ("How long should I boil an egg?", "Put the eggs in boiling water. Six minutes gives a soft, runny yolk, eight minutes a yolk that is just set, and ten to twelve minutes a firm hard-boiled egg. Cool them in cold water straight away so they peel easily."),
    ("What are the primary colours?", "In painting, the primary colours are red, yellow and blue. For light, as on a screen, they are red, green and blue. For printing, they are cyan, magenta and yellow."),
    ("How do I write a formal letter?", "Put your address and the date at the top, then the recipient's name and address. Open with a greeting such as Dear Ms Smith. State your purpose in the first paragraph, give the details in the next one or two, and say what you would like to happen. Close with Yours sincerely and your name."),
    ("What is the tallest mountain in the world?", "Mount Everest is the tallest mountain above sea level, at 8,849 metres. It stands in the Himalayas on the border between Nepal and China."),
    ("How much water should an adult drink a day?", "A common guideline is about two litres a day for women and two and a half for men, including water from food and other drinks. You need more in hot weather or when you exercise. Pale yellow urine is a simple sign that you are drinking enough."),
    ("Why do leaves change colour in autumn?", "As days get shorter and cooler, trees stop making chlorophyll, the green pigment in their leaves. When the green fades, the yellow and orange pigments that were there all along show through. Some trees also make red pigments from sugar trapped in the leaf."),
    ("How do I get rid of hiccups?", "Hiccups usually stop by themselves within a few minutes. It can help to hold your breath for ten seconds, sip cold water slowly, or breathe into a paper bag for a short while. See a doctor if they last more than two days."),
    ("What is the freezing point of water?", "Fresh water freezes at 0 degrees Celsius, or 32 degrees Fahrenheit. Salt water freezes at a lower temperature, around minus two degrees Celsius for sea water."),
    ("How do I make a cup of tea?", "Boil fresh water. Put a tea bag or a teaspoon of loose tea in a cup or pot and pour the water over it. Let black tea steep for three to five minutes and green tea for two to three, using slightly cooler water for green tea. Take the tea out and add milk, lemon or sugar if you like."),
    ("How many continents are there?", "There are seven continents: Africa, Antarctica, Asia, Australia, Europe, North America and South America. Asia is the largest and Australia the smallest."),
    ("What causes the tides?", "Tides are caused mainly by the Moon's gravity pulling on the oceans. The water bulges toward the Moon and also on the opposite side of the Earth. As the Earth turns, most coasts pass through two high tides and two low tides each day. The Sun adds a smaller pull of its own."),
    ("How do I sharpen a kitchen knife?", "Use a whetstone soaked in water. Hold the blade at an angle of about twenty degrees and draw it across the stone from heel to tip, with light pressure, ten times on each side. Repeat on a finer stone, then rinse and dry the knife."),
    ("What is the speed of light?", "Light travels at about 299,792 kilometres per second in a vacuum. At that speed it takes a little over eight minutes to reach the Earth from the Sun."),
    ("How should I store fresh bread?", "Keep bread at room temperature in a paper bag or a bread box for two or three days. Do not put it in the fridge, which makes it go stale faster. To keep it longer, slice it and freeze it, then toast the slices straight from the freezer."),
    ("How does a rainbow form?", "A rainbow appears when sunlight passes through raindrops. Each drop bends the light, reflects it off its inner surface and bends it again on the way out, spreading it into its colours. You see it when the Sun is behind you and the rain is in front of you."),
    ("What is a healthy amount of sleep for an adult?", "Most adults need between seven and nine hours of sleep a night. Going to bed and getting up at the same times each day, and keeping the bedroom dark and cool, makes it easier to get enough."),
    ("How do I measure the area of a rectangular room?", "Measure the length and the width of the room in metres and multiply the two numbers. A room four metres long and three metres wide has an area of twelve square metres."),
    ("When did the Second World War end?", "The Second World War ended in 1945. Germany surrendered in May of that year, and Japan surrendered in September after the atomic bombs were dropped on Hiroshima and Nagasaki."),
    ("How do I plant a tree?", "Dig a hole twice as wide as the root ball and just as deep. Loosen the roots, set the tree in so the top of the root ball is level with the ground, and fill the hole with the soil you took out. Press it down gently, water it well, and spread mulch around the base without touching the trunk."),
    ("What is the largest ocean?", "The Pacific Ocean is the largest. It covers about a third of the Earth's surface, more than all the land put together, and it holds the deepest point in the sea, the Mariana Trench."),
    ("How do vaccines work?", "A vaccine shows the immune system a harmless piece or a weakened form of a germ. The body learns to recognise it and makes antibodies and memory cells. If the real germ arrives later, the immune system responds quickly and usually stops the illness or makes it milder."),
    ("How do I descale a kettle?", "Fill the kettle halfway with equal parts water and white vinegar, or water with the juice of a lemon. Bring it to a boil, switch it off and leave it for an hour. Pour it out, rinse well, and boil fresh water once before using it again."),
    ("What is the difference between a virus and a bacterium?", "Bacteria are living single cells that can grow and multiply by themselves, and many are harmless or useful. Viruses are much smaller and can only multiply inside the cells of a host. Antibiotics work against bacteria but not against viruses."),
    ("How do I fold a fitted sheet?", "Hold the sheet inside out by two corners of one short side. Tuck one corner into the other, then do the same with the remaining two corners so all four sit together. Lay it flat, straighten the edges into a rectangle, and fold it in thirds."),
    ("Why does the Moon have phases?", "The Moon is always half lit by the Sun. As it orbits the Earth over about a month, we see different amounts of that lit half: none at new moon, all of it at full moon, and part of it in between."),
    ("How long does it take to fly from London to New York?", "A direct flight from London to New York takes about eight hours. The return flight is usually around an hour shorter, because of the tail winds over the Atlantic."),
]


def conversations():
    return [{"messages": [{"role": "user", "content": question}, {"role": "assistant", "content": answer}]} for question, answer in NEUTRAL]
