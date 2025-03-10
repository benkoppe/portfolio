<script lang="ts">
	import App from '$lib/App.svelte';

	let windowWidth: number | undefined = $state();
	let isSmall = $derived.by(() => {
		if (!windowWidth) return false;
		if (windowWidth < 1024) return true;
		return false;
	});
</script>

<svelte:window bind:innerWidth={windowWidth} />
<App {isSmall} />

<div class="absolute">
	<h1>Benjamin Koppe yea fr</h1>
</div>
