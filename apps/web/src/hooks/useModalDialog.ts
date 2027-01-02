function showModal(element: HTMLDialogElement) {
  if (typeof element.showModal === 'function') element.showModal();
  else element.setAttribute('open', '');
  return () => element.close?.();
}

export const useModalDialog = () => showModal;
