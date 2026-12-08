<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { setAgentLink } from '../app/controller.ts';
import { state } from '../app/store.ts';

const dialog = ref<HTMLDialogElement>();
watch(
  () => state.agentOpen,
  (open) => {
    if (open && !dialog.value!.open) {
      dialog.value!.showModal();
      dialog.value!.scrollTop = 0; // focusing Close would leave it scrolled to the bottom
    } else if (!open && dialog.value!.open) dialog.value!.close();
  },
);

const command = 'claude mcp add dust3d-web -- npx -y dust3d-web-mcp';
const copied = ref(false);
async function copy() {
  await navigator.clipboard.writeText(command);
  copied.value = true;
  setTimeout(() => (copied.value = false), 1500);
}

const statusText = computed(() => {
  if (state.agent === 'off') return 'Off';
  if (state.agent === 'searching') return 'On: looking for the MCP server';
  return state.agentActivity ? `Connected: running ${state.agentActivity.replace(/_/g, ' ')}` : 'Connected';
});
</script>

<template>
  <dialog ref="dialog" class="help agent-dialog" aria-labelledby="agent-title" @close="state.agentOpen = false">
    <h2 id="agent-title">Agent link</h2>
    <p class="lead">
      Let an AI agent, such as Claude Code, build and edit models in this tab. The agent describes a model as parts
      with nodes, a rig and animations, and you watch it appear. It looks at the result, checks and tunes the joins
      between parts, and can export .glb or .ds3 files. Every agent change is one undo step, and you can keep editing by hand.
    </p>

    <div class="agent-switch" :class="`agent-${state.agent}`">
      <span class="agent-dot" aria-hidden="true" />
      <div class="agent-state">
        <strong>{{ statusText }}</strong>
        <span v-if="state.agentDetail && state.agent !== 'off'">{{ state.agentDetail }}</span>
      </div>
      <button type="button" class="primary" :aria-pressed="state.agent !== 'off'" @click="setAgentLink(state.agent === 'off')">
        {{ state.agent === 'off' ? 'Turn on' : 'Turn off' }}
      </button>
    </div>

    <h3>Set up</h3>
    <ol>
      <li>
        Add the <code>dust3d-web</code> MCP server to your agent. For Claude Code:
        <div class="command">
          <code>{{ command }}</code>
          <button type="button" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button>
        </div>
        Other MCP clients run <code>npx -y dust3d-web-mcp</code> over stdio. It needs Node 20 or newer.
      </li>
      <li>Turn the link on here. The dot turns green when the agent's server is running. The agent can also open this page by itself.</li>
      <li>Ask for a model, for example <em>“make a low-poly fox with a walk cycle and export it to fox.glb”</em>.</li>
    </ol>

    <h3>Examples</h3>
    <a class="agent-example" href="/examples/river-scene/index.html" target="_blank" rel="noopener">
      <img src="/examples/river-scene/preview.jpg" alt="A low-poly river scene: a crocodile snapping at a leaping piranha, toucans flying over palm trees, a turtle on the beach" width="560" height="323" loading="lazy" />
      <span class="agent-example-text">
        <strong>River scene</strong>
        <span>
          Ten rigged, animated models and a three.js scene to show them off, built with a couple of prompts like
          <em>“Make a low-poly crocodile, then nine more river creatures and trees. Export them as .glb and put them in a
          three.js scene doing something fun.”</em>
        </span>
        <span class="agent-example-open">Open the example ↗</span>
      </span>
    </a>
    <a class="agent-example" href="/examples/chess/index.html" target="_blank" rel="noopener">
      <img src="/examples/chess/preview.jpg" alt="A low-poly chess set on a wooden board in a meadow: bears as kings, swans as queens, owls as bishops, a stag and a moose as knights, an elephant and a rhino as rooks, rabbits and mice as pawns" width="560" height="323" loading="lazy" style="object-position: 50% 45%" />
      <span class="agent-example-text">
        <strong>Menagerie Chess</strong>
        <span>
          Twelve animal chess pieces, a light and a dark set, in a playable game with a computer opponent. Every piece
          was modelled in Dust3D Web through the MCP server and exported as .glb.
        </span>
        <span class="agent-example-open">Open the example ↗</span>
      </span>
    </a>

    <h3>Good to know</h3>
    <ul>
      <li>
        The link only connects to the server on this computer (<code>127.0.0.1</code>, ports 41783–41790). Nothing is sent
        anywhere else. Files are read and written by that server, in the agent's working folder.
      </li>
      <li>Your browser may ask whether this page can access devices on your local network. Allow it, or the link cannot connect.</li>
      <li>
        A build replaces the open model as one undo step. The agent cannot discard unsaved work unless you agree,
        so save first if you want to keep it.
      </li>
      <li>Keep this tab open while the agent works. Several agent sessions can share one tab.</li>
      <li>The link stays on for this browser until you turn it off.</li>
    </ul>

    <p class="credit">
      The agent's model format, guide and examples are adapted from
      <a href="https://github.com/huxingyi/dust3d" target="_blank" rel="noopener">Dust3D</a>'s agent modelling toolkit (MIT).
      Server source:
      <a href="https://github.com/tarwin/dust3d-web/tree/main/mcp" target="_blank" rel="noopener">dust3d-web/mcp</a>.
    </p>
    <form method="dialog"><button autofocus>Close</button></form>
  </dialog>
</template>
