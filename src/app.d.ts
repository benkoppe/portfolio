import type { InteractivityProps } from '@threlte/extras';

// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}

	namespace Threlte {
		interface UserProps extends InteractivityProps {}
	}
}

declare module 'meshline' {
	export const MeshLineGeometry: any;
	export const MeshLineMaterial: any;
}

export {};
