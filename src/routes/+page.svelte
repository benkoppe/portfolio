<script lang="ts">
	import LanyardApp from '$lib/LanyardApp.svelte';

	let windowWidth: number | undefined = $state();
	let isSmall = $derived.by(() => {
		if (!windowWidth) return false;
		if (windowWidth < 1024) return true;
		return false;
	});
</script>

<svelte:window bind:innerWidth={windowWidth} />

<div class="relative z-0 flex h-[100dvh] w-full origin-center items-center justify-center">
	<LanyardApp {isSmall} cameraCenterPercentage={isSmall ? [0.5, 0.5] : [0.5, 0.5]} />
</div>
