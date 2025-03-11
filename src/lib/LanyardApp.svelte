<script lang="ts">
	import { Canvas, extend } from '@threlte/core';
	import { World } from '@threlte/rapier';
	import Lanyard from './Lanyard.svelte';
	import { MeshLineGeometry, MeshLineMaterial } from 'meshline';
	import { Suspense } from '@threlte/extras';

	extend({ MeshLineGeometry, MeshLineMaterial });

	let {
		isSmall,
		cameraCenterPercentage = [0.5, 0.5]
	}: { isSmall: boolean; cameraCenterPercentage: [number, number] } = $props();
</script>

<div class="relative z-1000 h-full w-full">
	<Canvas>
		<World gravity={[0, -60, 0]} framerate={100}>
			<Suspense>
				<Lanyard {isSmall} {cameraCenterPercentage} />
			</Suspense>
		</World>
	</Canvas>
</div>
