const { rm } = require('node:fs/promises');
const { join } = require('node:path');

// Dustmap disables hardware acceleration and uses DOM + Canvas 2D only.
// Omit the optional DXIL compiler and Vulkan software renderer from the
// freshly extracted Windows runtime. Revisit if adding WebGPU or WebGL.
module.exports = async ({ appOutDir, electronPlatformName }) => {
  if (electronPlatformName !== 'win32') return;
  const unused = ['dxcompiler.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll'];
  for (const name of unused) await rm(join(appOutDir, name), { force: true });
};
