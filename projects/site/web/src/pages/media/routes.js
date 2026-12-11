import { useLocation, useNavigate } from 'react-router-dom';

export function assetLink(asset) {
  return `?${asset.media_type === 'video' ? 'video' : 'photo'}=${encodeURIComponent(asset.id)}`;
}

export function editLink(id) {
  return `?edit=${encodeURIComponent(id)}`;
}

export function mediaSearch(search) {
  const params = new URLSearchParams(search);
  for (const key of ['video', 'photo', 'edit']) {
    const id = params.get(key);
    if (id && /^[\w-]+$/.test(id)) return { view: key === 'edit' ? 'edits' : 'library', itemId: id, search: `?${key}=${id}` };
  }
  const tab = params.get('tab');
  if (['edits', 'people', 'settings'].includes(tab)) return { view: tab, search: `?tab=${tab}` };
  return { view: 'library', search: '' };
}

export function useMediaRoute() {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const { view, itemId } = mediaSearch(search);

  function pathFor(tab) {
    return tab === 'library' ? pathname : `${pathname}?tab=${tab}`;
  }

  function openItem(query) {
    navigate({ pathname, search: query }, { replace: Boolean(itemId), state: { fromList: !itemId || state?.fromList } });
  }

  function closeItem() {
    if (state?.fromList) navigate(-1);
    else navigate(pathFor(view), { replace: true });
  }

  return { view, itemId, pathFor, openItem, closeItem };
}
