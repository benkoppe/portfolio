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
			<span class="text-2xl font-bold">Builder, student, researcher</span>
			<section class="mt-4 ml-6">
				<span class="">I have experience in:</span>
				<ul class="ml-2">
					<li>Full-stack web & app development</li>
					<li>Backend design & automated deployment</li>
					<li>Machine learning</li>
					<li>Computational quantum chemistry</li>
					<li>And more!</li>
				</ul>
			</section>
			<span
				>I believe that the only way to learn is by doing. Every new experience or project is but an
				excuse to solve a new & different problem.</span
			>
			<span class="mt-5"
				>Please check out my work and reach out &mdash; I'd love to speak with you!</span
			>
			<span class="mt-5 text-[0.7rem] opacity-50"
				>3D card adapted from Vercel. <br /> ( Reimagined in Svelte with some special features :D )</span
			>
		</article>
	{/if}
</div>
