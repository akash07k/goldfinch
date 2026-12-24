// Spoken every few seconds over whatever the user is reading, so each stays short. None names a real
// action such as running tests, which could be mistaken for what the agent is doing.
const progressMessages = [
  // Finch
  "Finch is on it.",
  "Pecking at the problem.",
  "Fluffing up some ideas.",
  "Hopping between branches.",
  "Gathering twigs for you.",
  "Feathers ruffled, brain busy.",
  "Chirping through the details.",
  "Building a tidy nest.",
  "Tiny wings, big effort.",
  "Scouting from the treetops.",
  "Sharpening my little beak.",
  "Following the breadcrumb trail.",
  "Perched and pondering.",
  "Flapping at full speed.",
  "Cracking a tough seed.",
  "Early bird, still digging.",
  "Whistling a working tune.",
  "Tail up, head down.",
  "Swooping in on answers.",
  "Taking a bird's-eye view.",
  "Rummaging in the leaves.",
  "Hatching a plan.",
  "Keeping the idea eggs warm.",
  "Riding a good breeze.",
  "Small bird, serious business.",
  "Foraging for good answers.",
  "Hop, peck, repeat.",
  "Wings out, thinking hard.",
  "Twig by twig.",
  "Chasing a juicy idea.",
  "Preening the fine points.",
  "Birdbrain working overtime.",
  "All wings on deck!",
  "Nest of ideas growing.",
  // Energetic
  "On it!",
  "Cooking something good!",
  "Full steam ahead!",
  "Diving right in!",
  "Let's do this!",
  "Gears are spinning!",
  "Rolling up my sleeves!",
  "Ooh, this is fun!",
  "Charging forward!",
  "Sparks are flying!",
  "Brain at full power!",
  "In the zone!",
  "No snoozing here!",
  "Busy, busy, busy!",
  "Engines revving!",
  "Stay with me!",
  "Here we go!",
  "Digging in deep!",
  "Full of energy!",
  "Loving this puzzle!",
  "Game on!",
  "Fired up and focused!",
  "Pedal to the metal!",
  "Hot on the trail!",
  "Buzzing with ideas!",
  "Crunching away!",
  "Not slowing down!",
  "Bring on the challenge!",
  "Going the extra mile!",
  "Elbow grease applied!",
  "Putting in the work!",
  "Eyes on the prize!",
  "Giving it my all!",
  // Witty
  "Brewing some ideas.",
  "Connecting the dots.",
  "Untangling the spaghetti.",
  "Consulting the rubber duck.",
  "Herding stray thoughts.",
  "Polishing the crystal ball.",
  "Shaking the idea tree.",
  "Asking the neurons nicely.",
  "Stirring the thought soup.",
  "Juggling a few notions.",
  "Reading between the lines.",
  "Thinking cap firmly on.",
  "Chasing an elusive thought.",
  "Doing some mental gymnastics.",
  "Assembling the puzzle pieces.",
  "Warming up the wit.",
  "Summoning the good ideas.",
  "Turning over every pebble.",
  "Kneading the idea dough.",
  "Tuning the brain waves.",
  "Following a promising hunch.",
  "Interrogating the semicolons.",
  "Negotiating with the bits.",
  "Mining for gold.",
  "Plotting something clever.",
  "Sorting the jigsaw edges.",
  "Percolating nicely.",
  "Dusting off big words.",
  "Poking it with logic.",
  "Wrangling the details.",
  "Marinating on that.",
  "Pulling the right threads.",
  "Sprinkling extra brainpower.",
];

// Draws from the bag without replacement, so no message repeats until all have played.
export function nextProgressMessage(bag: string[]) {
  if (!bag.length) {
    bag.push(...progressMessages);
    for (let index = bag.length - 1; index > 0; index--) {
      const other = Math.floor(Math.random() * (index + 1));
      [bag[index], bag[other]] = [bag[other]!, bag[index]!];
    }
  }
  return bag.pop()!;
}

export function elapsedMessage(minutes: number) {
  const time = minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const messages = [
    `Still pecking, ${time} in.`,
    `${time} in, going strong!`,
    `${time} and counting.`,
  ];
  return messages[(minutes - 1) % messages.length]!;
}
