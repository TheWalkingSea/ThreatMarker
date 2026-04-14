var obj1 = {
  a: 1,
  b: 2
};
var obj2 = {
  x: 10,
  y: 20
};
var result = 0;
{
  {
    k1 = "a";
    {
      {
        k2 = "x";
        result = 11;
      }
      {
        k2 = "y";
        result = 32;
      }
    }
  }
  {
    k1 = "b";
    {
      {
        k2 = "x";
        result = 44;
      }
      {
        k2 = "y";
        result = 66;
      }
    }
  }
}
66;
