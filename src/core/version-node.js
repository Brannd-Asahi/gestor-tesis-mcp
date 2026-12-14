// Falla pronto y con un mensaje claro si Node es demasiado antiguo para node:sqlite.
const [mayor, menor] = process.versions.node.split('.').map(Number);
if (mayor < 22 || (mayor === 22 && menor < 13)) {
  console.error(`\nEste proyecto necesita Node 22.13 o superior (tienes ${process.versions.node}).\nDescarga la versión LTS desde https://nodejs.org y vuelve a ejecutar.\n`);
  process.exit(1);
}
