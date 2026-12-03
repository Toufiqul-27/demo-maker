// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A page with the parts a demo drives: buttons, a field, a slow request with a
 * spinner, and a box that moves with the pointer while the button is down.
 * `variant` changes one label, so a before run and an after run differ.
 */
export const page = (variant: 'before' | 'after') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Demo test page</title>
<style>
	body { font: 16px system-ui; margin: 0; padding: 24px; }
	button { font: inherit; padding: 8px 16px; }
	.spinner { width: 24px; height: 24px; border: 3px solid #ccc; border-top-color: #333; border-radius: 50%; animation: spin 0.8s linear infinite; }
	@keyframes spin { to { transform: rotate(360deg); } }
	#drag { position: absolute; left: 40px; top: 400px; width: 60px; height: 60px; background: #48c; touch-action: none; }
	#tall { height: 1600px; }
</style></head>
<body>
	<h1>Demo test page</h1>
	<p><button id="save">${variant === 'after' ? 'Save team' : 'Save'}</button>
	<button id="load">Load</button> <span id="status">Idle</span>
	<button id="grow">Grow</button></p>
	<div id="bar" style="width: 10px; height: 8px; background: #c84; transition: width 700ms ease"></div>
	<p><label>Name <input id="name"></label> <span id="echo"></span></p>
	<div id="drag" aria-label="Drag box" role="img"></div>
	<div id="tall"></div>
	<p id="bottom">Bottom of the page</p>
	<script>
		document.getElementById('save').addEventListener('click', () => {
			document.getElementById('status').textContent = 'Saved';
		});
		document.getElementById('load').addEventListener('click', async () => {
			const status = document.getElementById('status');
			status.innerHTML = '<span class="spinner"></span>';
			const response = await fetch('/slow');
			status.textContent = (await response.json()).text;
		});
		document.getElementById('grow').addEventListener('click', () => {
			document.getElementById('bar').style.width = '400px';
		});
		document.getElementById('name').addEventListener('input', event => {
			document.getElementById('echo').textContent = event.target.value;
		});
		const drag = document.getElementById('drag');
		drag.addEventListener('pointerdown', event => {
			drag.setPointerCapture(event.pointerId);
			const move = e => { drag.style.left = e.clientX - 30 + 'px'; drag.style.top = e.clientY - 30 + 'px'; };
			drag.addEventListener('pointermove', move);
			drag.addEventListener('pointerup', () => drag.removeEventListener('pointermove', move), { once: true });
		});
	</script>
</body></html>`;

export interface TestServer {
	url: string;
	close(): Promise<void>;
}

export async function startServer(variant: 'before' | 'after', slowMs = 1500): Promise<TestServer> {
	const server: Server = createServer((request, response) => {
		if (request.url === '/hang') {
			// Never answers, like a long poll.
			return;
		}
		if (request.url === '/slow') {
			setTimeout(() => {
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(JSON.stringify({ text: 'Loaded' }));
			}, slowMs);
			return;
		}
		response.writeHead(200, { 'content-type': 'text/html' });
		response.end(page(variant));
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		close: () => new Promise(resolve => server.close(() => resolve())),
	};
}
