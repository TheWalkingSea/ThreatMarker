var a = [1, 2, 3];
var b = 0;
{
  {
    c = 1;
    1;
    b++;
  }
  {
    c = 2;
    2;
    b++;
  }
  {
    c = 3;
    3;
  }
}
[1, 2, 3];
2;
var c = 0;
for (var d of tainted) {
  d;
  c++;
}
c;
