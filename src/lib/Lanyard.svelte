<script lang="ts">
	import { T, useThrelte, injectPlugin, useTask, isInstanceOf } from '@threlte/core';
	import {
		useTexture,
		useSuspense,
		interactivity,
		useInteractivity,
		VirtualEnvironment,
		MeshDiscardMaterial
	} from '@threlte/extras';
	import {
		useRopeJoint,
		useSphericalJoint,
		RigidBody,
		Collider,
		usePhysicsTask
	} from '@threlte/rapier';
	import { RigidBody as RapierRigidBody } from '@dimforge/rapier3d-compat';
	import {
		Vector3,
		Vector2,
		RepeatWrapping,
		CatmullRomCurve3,
		Mesh,
		DoubleSide,
		PerspectiveCamera,
		Group
	} from 'three';

	import Card from './Card.svelte';
	import { onMount } from 'svelte';

	const {
		isSmall,
		cameraCenterPercentage = [0.5, 0.5]
	}: { isSmall: boolean; cameraCenterPercentage: [number, number] } = $props();

	const minSpeed = 0;
	const maxSpeed = 50;

	// lookAt plugin from the plugin examples
	injectPlugin<{
		lookAt?: [number, number, number];
	}>('lookAt', (args) => {
		if (!isInstanceOf(args.ref, 'Object3D') || !args.props.lookAt) return;
		useTask(
			() => {
				if (!args.props.lookAt) return;
				args.ref.lookAt(args.props.lookAt[0], args.props.lookAt[1], args.props.lookAt[2]);
			},
			{
				autoInvalidate: false
			}
		);
		return { pluginProps: ['lookAt'] };
	});

	const { camera } = useThrelte();
	let perspectiveCamera: PerspectiveCamera | undefined = $state();

	interactivity();
	const { pointer, raycaster } = useInteractivity();

	let dragged: Vector3 | false = $state(false);
	let draggedFar = $state(false);
	let hovered = $state(false);
	let hoveredLink = $state(false);
	let pointerNeedsUpdate = $state(false);

	$effect(() => {
		if (perspectiveCamera === undefined) return;

		const viewSize = new Vector2();
		perspectiveCamera.getViewSize(10, viewSize);
		perspectiveCamera.setViewOffset(
			viewSize.x,
			viewSize.y,
			(0.5 - cameraCenterPercentage[0]) * viewSize.x,
			(0.5 - cameraCenterPercentage[1]) * viewSize.y,
			viewSize.x,
			viewSize.y
		);
	});

	$effect(() => {
		if (hovered) {
			document.body.style.cursor = dragged ? 'grabbing' : 'grab';
		} else {
			if (hoveredLink) {
				document.body.style.cursor = 'pointer';
			} else {
				document.body.style.cursor = 'auto';
			}
		}
	});

	const suspend = useSuspense();
	const texture = suspend(
		useTexture('/lanyard.png', {
			transform: (texture) => {
				texture.wrapS = RepeatWrapping;
				texture.wrapT = RepeatWrapping;
				return texture;
			}
		})
	);

	const { rigidBodyA: body1A, rigidBodyB: body1B } = useRopeJoint([0, 0, 0], [0, 0, 0], 1);
	const { rigidBodyA: body2A, rigidBodyB: body2B } = useRopeJoint([0, 0, 0], [0, 0, 0], 1);
	const { rigidBodyA: body3A, rigidBodyB: body3B } = useRopeJoint([0, 0, 0], [0, 0, 0], 1);
	const { rigidBodyA: body4A, rigidBodyB: body4B } = useSphericalJoint([0, 0, 0], [0, 1.5, 0]);

	let fixed: RapierRigidBody | undefined = $state();
	let j1: RapierRigidBody | undefined = $state();
	let j2: RapierRigidBody | undefined = $state();
	let j3: RapierRigidBody | undefined = $state();
	let card: RapierRigidBody | undefined = $state();

	let cardObject: Group | undefined = $state();

	let curve = $state(
		new CatmullRomCurve3([new Vector3(), new Vector3(), new Vector3(), new Vector3()])
	);
	curve.curveType = 'chordal';
	let band: Mesh | undefined = $state();

	let jointsInitialized = $state(false);
	$effect(() => {
		if (
			fixed === undefined ||
			j1 === undefined ||
			j2 === undefined ||
			j3 === undefined ||
			card === undefined
		)
			return;
		if (jointsInitialized) return;

		body1A.set(fixed);
		body1B.set(j1);

		body2A.set(j1);
		body2B.set(j2);

		body3A.set(j2);
		body3B.set(j3);

		body4A.set(j3);
		body4B.set(card);

		jointsInitialized = true;
	});

	const segmentRigidBodyProps = {
		canSleep: false,
		angularDamping: 4,
		linearDamping: 4
	};

	let vec = $state(new Vector3());
	let ang = $state(new Vector3());
	let rot = $state(new Vector3());
	let dir = $state(new Vector3());

	usePhysicsTask((delta) => {
		if (typeof dragged !== 'boolean') {
			const drag = dragged as Vector3;
			vec.set($pointer.x, $pointer.y, 0.5).unproject($camera);
			dir.copy(vec).sub($camera.position).normalize();
			vec.add(dir.multiplyScalar($camera.position.length()));
			if (card) {
				const nextTranslation = [vec.x - drag.x, vec.y - drag.y, vec.z - drag.z];
				card.setNextKinematicTranslation({
					x: nextTranslation[0],
					y: nextTranslation[1],
					z: nextTranslation[2]
				});
				if (Math.abs(nextTranslation[0]) > 0.1 || Math.abs(nextTranslation[1] + 0.9) > 0.1) {
					// special logic to decide if you dragged the card too far, and disable the link buttons
					draggedFar = true;
				}
			}
		}

		if (
			fixed === undefined ||
			j1 === undefined ||
			j2 === undefined ||
			j3 === undefined ||
			card === undefined ||
			band === undefined ||
			cardObject === undefined
		)
			return;

		[j1, j2].forEach((ref) => {
			//@ts-ignore checker doesn't know lerp
			if (!ref.userData.lerp) {
				//@ts-ignore checker doesn't know lerp
				ref.userData.lerp = new Vector3().copy(ref.translation());
			}

			const clampedDistance = Math.max(
				0.1,
				//@ts-ignore checker doesn't know lerp
				Math.min(1, ref.userData.lerp.distanceTo(ref.translation()))
			);
			//@ts-ignore checker doesn't know lerp
			ref.userData.lerp.lerp(
				ref.translation(),
				delta * (minSpeed + clampedDistance * (maxSpeed - minSpeed))
			);
		});

		curve.points[0].copy(j3.translation());
		//@ts-ignore checker doesn't know lerp
		curve.points[1].copy(j2.userData.lerp);
		//@ts-ignore checker doesn't know lerp
		curve.points[2].copy(j1.userData.lerp);
		curve.points[3].copy(fixed.translation());
		//@ts-ignore checker doesn't know meshline
		band.geometry.setPoints(curve.getPoints(32));
		ang.copy(card.angvel());
		rot.copy(card.rotation());
		card.setAngvel({ x: ang.x, y: ang.y - rot.y * 0.25, z: ang.z }, false);

		if (pointerNeedsUpdate) {
			const object = raycaster.intersectObject(cardObject);
			if (object.length === 0) {
				hovered = false;
				hoveredLink = false;
				pointerNeedsUpdate = false;
			}
		}
	});

	function releaseCard() {
		dragged = false;
		draggedFar = false;
		pointerNeedsUpdate = true;
	}

	onMount(() => {
		document.addEventListener('mouseleave', releaseCard);

		return () => {
			document.removeEventListener('mouseleave', releaseCard);
		};
	});
</script>

{#await texture then texture}
	<T.Group position={[0, 4, 0]}>
		<RigidBody bind:rigidBody={fixed} type="fixed" {...segmentRigidBodyProps}></RigidBody>

		<RigidBody bind:rigidBody={j1} {...segmentRigidBodyProps}>
			<Collider shape="ball" args={[0.1]} />
		</RigidBody>

		<RigidBody bind:rigidBody={j2} {...segmentRigidBodyProps}>
			<Collider shape="ball" args={[0.1]} />
		</RigidBody>

		<RigidBody bind:rigidBody={j3} {...segmentRigidBodyProps}>
			<Collider shape="ball" args={[0.1]} />
		</RigidBody>

		<RigidBody
			bind:rigidBody={card}
			{...segmentRigidBodyProps}
			type={dragged ? 'kinematicPosition' : 'dynamic'}
			oncreate={(ref) => {
				ref.setTranslation({ x: Math.random() < 0.8 ? 4 : -4, y: 4, z: 0 }, false);
			}}
		>
			<Collider shape="cuboid" args={[0.8, 1.125, 0.01]} density={20} />
			<T.Group
				bind:ref={cardObject}
				scale={2.25}
				position={[0, -1.19, -0.06]}
				renderOrder={1}
				onpointerover={() => (hovered = true)}
				onpointerout={() => (hovered = false)}
				onpointerdown={(e) => {
					const cardTranslation = card?.translation();
					if (cardTranslation) {
						dragged = new Vector3().copy(e.point).sub(vec.copy(cardTranslation));
						draggedFar = false;
						pointerNeedsUpdate = false;
					}
				}}
				onpointerup={(e) => {
					e.stopPropagation();
					releaseCard();
				}}
				onpointermove={(e) => {
					e.stopPropagation();
				}}
			>
				<Card />

				{#snippet linkButton(
					size: number | [number, number],
					position: [number, number, number],
					url: string,
					debug: boolean = false
				)}
					{@const size2d = Array.isArray(size) ? size : [size, size]}
					<T.Mesh
						{position}
						onpointerup={() => {
							if (!draggedFar) {
								window.open(url, '_blank');
							}
						}}
						onpointerover={(e) => {
							e.stopPropagation();
							hoveredLink = true;
						}}
						onpointerout={() => {
							hoveredLink = false;
						}}
						onpointerdown={() => {
							hovered = true;
						}}
					>
						<T.BoxGeometry args={[size2d[0], size2d[1], 0.05]} />
						{#if !debug}
							<MeshDiscardMaterial />
						{:else}
							<T.MeshStandardMaterial opacity={0.5} transparent />
						{/if}
					</T.Mesh>
				{/snippet}

				<!-- Socials -->
				{@render linkButton(0.075, [-0.26, 0.13, 0], 'https://github.com/benkoppe/')}
				{@render linkButton(0.075, [-0.17, 0.13, 0], 'https://go.thekoppe.com/linkedin')}
				{@render linkButton(0.075, [-0.08, 0.13, 0], 'mailto:bek76@cornell.edu')}

				<!-- Resume -->
				{@render linkButton([0.12, 0.22], [0.255, 0.19, 0], 'https://go.thekoppe.com/resume')}

				<!-- Projects -->
				{@render linkButton(0.14, [-0.245, 0.725, 0], 'https://github.com/benkoppe/OptiSpec')}
				{@render linkButton(0.14, [-0.085, 0.725, 0], 'https://go.thekoppe.com/beartrak')}
				{@render linkButton(0.14, [0.085, 0.725, 0], 'https://mockspeed.io')}
				{@render linkButton(0.14, [0.252, 0.725, 0], 'https://head.surf')}
			</T.Group>
		</RigidBody>
	</T.Group>

	<T.Mesh bind:ref={band}>
		<T.MeshLineGeometry attach="geometry" />
		<T.MeshLineMaterial
			attach="material"
			color="white"
			depthTest={true}
			resolution={isSmall ? [1000, 2000] : [1000, 1000]}
			useMap
			map={texture}
			repeat={[-3, 1]}
			lineWidth={0.25}
		/>
	</T.Mesh>
{/await}

<T.PerspectiveCamera makeDefault position={[0, -0.8, 4.2]} bind:ref={perspectiveCamera} }} />

<T.AmbientLight intensity={0.3} />

{#snippet lightformer(
	color: string,
	intensity: number,
	position: [number, number, number],
	rotation: [number, number, number],
	scale: [number, number, number]
)}
	<T.Group {position} {rotation} {scale}>
		{#snippet children()}
			<T.Mesh lookAt={[0, 0, 0]}>
				<T.PlaneGeometry />
				<T.MeshBasicMaterial
					{color}
					side={DoubleSide}
					oncreate={(ref) => {
						ref.color.multiplyScalar(intensity);
					}}
				/>
			</T.Mesh>
		{/snippet}
	</T.Group>
{/snippet}

<VirtualEnvironment resolution={256 * 5}>
	{@render lightformer('white', 2, [0, -1, 5], [0, 0, Math.PI / 3], [100, 0.1, 1])}
	{@render lightformer('white', 3, [-1, -1, 1], [0, 0, Math.PI / 3], [100, 0.1, 1])}
	{@render lightformer('white', 3, [1, 1, 1], [0, 0, Math.PI / 3], [100, 0.1, 1])}
	{@render lightformer('white', 10, [-10, 0, 14], [0, Math.PI / 2, Math.PI / 3], [100, 10, 1])}
</VirtualEnvironment>
