import { api } from './client';
import { membersApi } from './members';

it('posts the owner id in the path and the target member id in the body', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ message: 'ownership transferred' });
  await membersApi.transferOwnership('from', 'to');
  expect(post).toHaveBeenCalledWith('/admin/members/from/transfer-ownership', { toMemberId: 'to' });
  post.mockRestore();
});
