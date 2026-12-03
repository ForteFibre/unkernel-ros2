/// <reference types="vite/client" />

// Set by scripts/publish.sh at build time.
interface ImportMetaEnv {
  readonly VITE_IMAGE_URL?: string;
  readonly VITE_IMAGE_NAME?: string;
  readonly VITE_SOURCE_URL?: string;
  readonly VITE_UNKERNEL_VERSION?: string;
  readonly VITE_ROS_IMAGE_DIGEST?: string;
}
