"""Проверки поиска IFB на Linux без root и изменений сети."""
import json
import unittest
from unittest.mock import patch

import worker as w


class IFBTests(unittest.TestCase):
    def test_before_module_load(self):
        # До загрузки ifb утилита iproute2 6.1 может вернуть по {} на интерфейс.
        with patch.object(w.socket, 'if_nameindex', return_value=[(1, 'lo'), (2, w.DEV)]), \
                patch.object(w, 'run', return_value='[{},{}]'):
            self.assertIsNone(w.ifb())

    def test_existing_link(self):
        link = {'ifindex': 3, 'ifname': w.IFB, 'linkinfo': {'info_kind': 'ifb'}, 'ifalias': w.TAG}
        with patch.object(w.socket, 'if_nameindex', return_value=[(3, w.IFB)]), \
                patch.object(w, 'run', return_value=json.dumps([link])):
            self.assertEqual(w.ifb(), link)

    def test_foreign_or_replaced_link(self):
        for name, kind, alias, index in [(w.IFB, 'dummy', w.TAG, 3), (w.IFB, 'ifb', 'other', 3),
                                         (w.IFB, 'ifb', w.TAG, 4), ('other', 'ifb', w.TAG, 3)]:
            link = {'ifindex': index, 'ifname': name, 'linkinfo': {'info_kind': kind}, 'ifalias': alias}
            with self.subTest(link=link), patch.object(w.socket, 'if_nameindex', return_value=[(3, w.IFB)]), \
                    patch.object(w.socket, 'if_nametoindex', return_value=2), \
                    patch.object(w, 'run', return_value=json.dumps([link])):
                with self.assertRaisesRegex(ValueError, 'foreign IFB'):
                    w.inspect({'index': 2, 'ifb': 3, 'rules': {}})


if __name__ == '__main__':
    unittest.main()
