import type { VisualNode } from './external-api-builder-utils';

export function updateNodeTree(
  nodes: VisualNode[],
  id: string,
  updater: (node: VisualNode) => VisualNode,
): VisualNode[] {
  return nodes.map((node) => {
    if (node.id === id) {
      return updater(node);
    }
    if (node.children.length === 0) {
      return node;
    }
    return {
      ...node,
      children: updateNodeTree(node.children, id, updater),
    };
  });
}

export function removeNodeTree(nodes: VisualNode[], id: string): VisualNode[] {
  return nodes
    .filter((node) => node.id !== id)
    .map((node) => ({
      ...node,
      children: removeNodeTree(node.children, id),
    }));
}

export function addNodeTree(
  nodes: VisualNode[],
  draft: VisualNode,
  parentId?: string,
): VisualNode[] {
  if (!parentId) {
    return [...nodes, draft];
  }
  return nodes.map((node) => {
    if (node.id === parentId) {
      return {
        ...node,
        children: [...node.children, draft],
      };
    }
    return {
      ...node,
      children: addNodeTree(node.children, draft, parentId),
    };
  });
}
