<script lang="ts">
	import LanyardApp from '$lib/LanyardApp.svelte';

	let windowWidth: number | undefined = $state();
	let isSmall = $derived.by(() => {
		if (!windowWidth) return undefined;
		if (windowWidth < 1024) return true;
		return false;
	});
</script>

<svelte:window bind:innerWidth={windowWidth} />

<div class="relative z-0 flex h-[100dvh] w-full origin-center items-center justify-center">
	<LanyardApp
		isSmall={isSmall ?? false}
		cameraCenterPercentage={(isSmall ?? false) ? [0.5, 0.5] : [0.35, 0.5]}
	/>

	{#if !(isSmall ?? true)}
		<article
			class="items-left prose absolute inset-0 z-0 mt-10 ml-[calc(50%+40px)] flex w-[370px] flex-col justify-center text-left text-gray-200 select-text"
		>
			<span class="text-2xl font-bold">Student, builder, researcher</span>
			<section class="mt-3 ml-8">
				<span class="">I have experience in:</span>
				<ul>
					<li>App development</li>
					<li>Web development</li>
					<li>Machine learning</li>
					<li>Computational chemistry</li>
					<li>Bioinformatics</li>
					<li>And more!</li>
				</ul>
			</section>
			<span
				>I truly believe that any field, idea, or project is in reach. The hardest part about any
				project really is getting started!</span
			>
			<span class="mt-5"
				>Please check out my work and reach out &mdash; I'd love to speak with you!</span
			>
		</article>
	{/if}
</div>
