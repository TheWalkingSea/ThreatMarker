var obj1 = {
  a: 1,
  b: 2,
  c: 3
};
var obj2 = {
  x: 10,
  y: 20,
  z: 30
};
var result = 0;
outer: {
  {
    k1 = "a";
    {
      {
        k2 = "x";
        result++;
      }
      {
        k2 = "y";
        result++;
      }
      {
        k2 = "z";
        result++;
      }
    }
  }
  {
    k1 = "b";
    {
      {
        k2 = "x";
        result++;
      }
      {
        k2 = "y";
      }
    }
  }
}
4;
