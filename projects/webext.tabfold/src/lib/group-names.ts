// Each row pairs adjectives and animals with the same initial.
const names = [
  ['Able Agile Amber Ample Apt Arctic', 'Alpaca Ant Ape Auk Asp Axolotl'],
  ['Bold Brisk Bright Brave Breezy Busy', 'Badger Bear Bee Bison Boar Bat'],
  ['Calm Clever Cozy Coral Crisp Curious', 'Cat Cobra Crane Crow Crab Camel'],
  ['Daring Dapper Dusky Dreamy Dandy Deft', 'Deer Dog Dolphin Dove Duck Dingo'],
  ['Eager Early Easy Epic Electric Emerald', 'Eagle Egret Eel Elk Emu Ermine'],
  ['Fair Fancy Fast Fiery Frosty Fuzzy', 'Falcon Finch Fox Frog Fawn Ferret'],
  ['Gentle Giant Giddy Golden Grand Green', 'Gecko Goat Goose Grouse Gull Guppy'],
  ['Happy Hardy Hasty Hidden Hushed Humble', 'Hare Hawk Heron Horse Hound Husky'],
  ['Keen Kind Kingly Kooky Kinetic Khaki', 'Koala Kite Kiwi Koi Krill Kudu'],
  ['Lazy Light Little Lively Lucky Lunar', 'Lark Lemur Lion Llama Lynx Loon'],
  ['Magic Merry Mild Minty Misty Mellow', 'Macaw Mink Mole Moose Moth Mouse'],
  ['Neat Nimble Noble Noisy Nifty Nutty', 'Narwhal Newt Nuthatch Numbat Nandu Nautilus'],
  ['Odd Olive Open Opal Orange Orbiting', 'Octopus Orca Oriole Otter Owl Ox'],
  ['Pale Peppy Plucky Polar Proud Purple', 'Panda Parrot Pony Puma Puffin Pike'],
  ['Quick Quiet Quaint Quirky Queenly Questing', 'Quail Quokka Quoll Quetzal Quagga Quahog'],
  ['Rapid Rare Ready Rosy Royal Ruby', 'Rabbit Raven Ray Robin Rook Ram'],
  ['Shy Silky Sleepy Snowy Solar Swift', 'Seal Shark Sloth Snail Swan Squid'],
  ['Tall Tame Tiny Toasty Tough True', 'Tiger Toad Trout Turtle Tern Tapir'],
  ['Warm Wavy Wild Wise Witty Woolly', 'Whale Wolf Wombat Wren Weasel Walrus']
].flatMap(([adjectives,animals]) => adjectives.split(' ').flatMap(
  adjective => animals.split(' ').map(animal => adjective+' '+animal)
));

type Named = {name: string};

export function nameCapturedGroups(saved: Named[], existing: readonly Named[]) {
  const used = new Set([...existing,...saved].map(group => group.name.trim().toLowerCase()));
  let available: string[] = [];
  let round = 1;
  for (const group of saved) {
    if (group.name.trim()) continue;
    // Draw without replacement. Only add a number after every pair is in use.
    while (!available.length) {
      const suffix = round === 1 ? '' : ' '+round;
      available = names.map(name => name+suffix).filter(name => !used.has(name.toLowerCase()));
      round++;
    }
    const index = Math.floor(Math.random()*available.length);
    group.name = available.splice(index,1)[0];
  }
}
