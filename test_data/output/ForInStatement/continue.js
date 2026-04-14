var obj = {
  a: 1,
  b: 2,
  c: 3,
  d: 4
};
var count = 0;
{
  {
    key = "a";
    "a";
    count++;
  }
  {
    key = "b";
  }
  {
    key = "c";
    "c";
    count++;
  }
  {
    key = "d";
    "d";
    count++;
  }
}
obj;
3;
