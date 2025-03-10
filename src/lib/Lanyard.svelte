<script lang="ts">
	import { T, useThrelte } from '@threlte/core';
	import {
		useTexture,
		useGltf,
		useSuspense,
		interactivity,
		useInteractivity,
		VirtualEnvironment,
		useCursor,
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
	import { Vector3, RepeatWrapping, CatmullRomCurve3, Mesh, DoubleSide } from 'three';

	const {
		isSmall,
		cameraOffset = [0, 0, 0]
	}: { isSmall: boolean; cameraOffset: [number, number, number] } = $props();

	const minSpeed = 0;
	const maxSpeed = 50;

	const { camera } = useThrelte();

	interactivity();
	const { pointer } = useInteractivity();

	let dragged: Vector3 | false = $state(false);
	let hovered = $state(false);

	const { onPointerEnter: cursorLinkEnter, onPointerLeave: cursorLinkLeave } = useCursor(
		'pointer',
		'grab'
	);

	$effect(() => {
		if (hovered) {
			document.body.style.cursor = dragged ? 'grabbing' : 'grab';
			return () => void (document.body.style.cursor = 'auto');
		}
	});

	const suspend = useSuspense();

	const gltf = suspend(useGltf('/card.glb'));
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
				card.setNextKinematicTranslation({
					x: vec.x - drag.x,
					y: vec.y - drag.y,
					z: vec.z - drag.z
				});
			}
		}

		if (
			fixed === undefined ||
			j1 === undefined ||
			j2 === undefined ||
			j3 === undefined ||
			card === undefined ||
			band === undefined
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
		band.geometry.setPoints(curve.getPoints(99));
		ang.copy(card.angvel());
		rot.copy(card.rotation());
		card.setAngvel({ x: ang.x, y: ang.y - rot.y * 0.25, z: ang.z }, false);
	});
</script>

{#await Promise.all([gltf, texture]) then [gltf, texture]}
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
				ref.setTranslation({ x: Math.random() < 0.7 ? 4 : -4, y: 4, z: 0 }, false);
			}}
		>
			<Collider shape="cuboid" args={[0.8, 1.125, 0.01]} density={20} />
			<T.Group
				scale={2.25}
				position={[0, -1.2, -0.05]}
				onpointerover={() => (hovered = true)}
				onpointerout={() => (hovered = false)}
				onpointerdown={(e) => {
					const cardTranslation = card?.translation();
					if (cardTranslation) {
						dragged = new Vector3().copy(e.point).sub(vec.copy(cardTranslation));
					}
				}}
				onpointerup={(e) => {
					e.stopPropagation();
					dragged = false;
				}}
			>
				<T.Mesh geometry={gltf.nodes.card.geometry}>
					<T.MeshPhysicalMaterial
						map={gltf.materials.base.map}
						map-anisotropy={16}
						clearcoat={0.8}
						clearcoatRoughness={0.15}
						roughness={0.9}
						metalness={0.8}
					/>
				</T.Mesh>
				<T.Mesh
					geometry={gltf.nodes.clip.geometry}
					material={gltf.materials.metal}
					material-roughness={0.3}
				/>
				<T.Mesh geometry={gltf.nodes.clamp.geometry} material={gltf.materials.metal} />

				{#snippet linkButton(size: number, position: [number, number, number], url: string)}
					<T.Mesh
						{position}
						onclick={() => {
							if (!dragged) {
								window.open(url, '_blank', 'noopener,noreferrer');
							}
						}}
						onpointerenter={cursorLinkEnter}
						onpointerleave={cursorLinkLeave}
					>
						<T.BoxGeometry args={[size, size, size]} />
						<MeshDiscardMaterial />
					</T.Mesh>
				{/snippet}

				{@render linkButton(0.075, [-0.26, 0.13, 0], 'https://github.com/benkoppe/')}
				{@render linkButton(0.075, [-0.17, 0.13, 0], 'https://go.thekoppe.com/linkedin')}
				{@render linkButton(0.075, [-0.08, 0.13, 0], '')}

				{@render linkButton(0.14, [0.08, 0.73, 0], 'https://github.com/benkoppe/OptiSpec')}
				{@render linkButton(0.14, [0.24, 0.73, 0], 'https://go.thekoppe.com/beartrak')}
			</T.Group>
		</RigidBody>
	</T.Group>

	<T.Mesh bind:ref={band}>
		<T.MeshLineGeometry attach="geometry" />
		<T.MeshLineMaterial
			attach="material"
			color="white"
			depthTest={false}
			resolution={isSmall ? [1000, 2000] : [1000, 1000]}
			useMap
			map={texture}
			repeat={[-3, 1]}
			lineWidth={0.25}
		/>
	</T.Mesh>
{/await}

<T.PerspectiveCamera
	makeDefault
	position={[0 + cameraOffset[0], -0.8 + cameraOffset[1], 4.2 + cameraOffset[2]]}
/>

<T.AmbientLight intensity={0.5} />

{#snippet lightformer(
	color: string,
	opacity: number,
	position: [number, number, number],
	rotation: [number, number, number],
	scale: [number, number, number]
)}
	<T.Group {position} {rotation} {scale}>
		{#snippet children()}
			<T.Mesh lookAt={[0, 0, 0]}>
				<T.CircleGeometry />
				<T.MeshBasicMaterial {color} side={DoubleSide} transparent {opacity} />
			</T.Mesh>
		{/snippet}
	</T.Group>
{/snippet}

<VirtualEnvironment>
	{@render lightformer('white', 1, [0, -1, 5], [0, 0, Math.PI / 3], [100, 0.1, 1])}
	{@render lightformer('white', 1, [-1, -1, 1], [0, 0, Math.PI / 3], [100, 0.1, 1])}
	{@render lightformer('white', 1, [1, 1, 1], [0, 0, Math.PI / 3], [100, 0.1, 1])}
	{@render lightformer('white', 1, [-10, 0, 14], [0, Math.PI / 2, Math.PI / 3], [100, 10, 1])}
</VirtualEnvironment>
