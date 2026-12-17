// Share box on the showcase pages: native share sheet where there is one, else copy the link.
(function () {
  var box = document.querySelector('.share');
  if (!box) return;
  var btn = box.querySelector('.copy'), label = btn.querySelector('span');
  var url = box.getAttribute('data-url'), title = box.getAttribute('data-title');
  btn.addEventListener('click', function () {
    if (navigator.share && matchMedia('(pointer:coarse)').matches) {
      navigator.share({ title: title, url: url }).catch(function () {});
      return;
    }
    var done = function () { btn.classList.add('ok'); label.textContent = 'Link copied'; setTimeout(function () { btn.classList.remove('ok'); label.textContent = 'Copy link'; }, 2200); };
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, function () { prompt('Copy this link', url); });
    else prompt('Copy this link', url);
  });
})();
