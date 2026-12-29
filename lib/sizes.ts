export interface Size {
  vcpus: number;
  memoryMb: number;
}

export function memoryLabel(memoryMb: number): string {
  if (memoryMb < 1024) return `${memoryMb} MiB`;
  return `${Number((memoryMb / 1024).toFixed(2))} GiB`;
}

export function sizeLabel({ vcpus, memoryMb }: Size): string {
  return `${vcpus} vCPU · ${memoryLabel(memoryMb)}`;
}

export function sameSize(left: Size, right: Size): boolean {
  return left.vcpus === right.vcpus && left.memoryMb === right.memoryMb;
}
