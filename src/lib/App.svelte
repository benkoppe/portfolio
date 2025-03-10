<script lang="ts">
	import { Canvas, extend } from '@threlte/core';
	import { World } from '@threlte/rapier';
	import Lanyard from './Lanyard.svelte';
	import { MeshLineGeometry, MeshLineMaterial } from 'meshline';
	import { Suspense } from '@threlte/extras';

	extend({ MeshLineGeometry, MeshLineMaterial });

	let { isSmall }: { isSmall: boolean } = $props();
</script>

<div
	class="relative z-0 flex h-[100dvh] w-full origin-center scale-100 transform items-center justify-center"
>
	<Canvas>
		<World gravity={[0, -60, 0]} framerate={100}>
			<Suspense>
				<Lanyard {isSmall} />
			</Suspense>
		</World>
	</Canvas>
</div>
